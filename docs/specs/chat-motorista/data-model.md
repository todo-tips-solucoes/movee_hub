# Data model — chat-motorista (migration `0136_chat_motorista.sql`)

Banco do hub. Arquivo único, idempotente (`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP … IF EXISTS`
antes de recriar constraint). Toda tabela nova: `ENABLE ROW LEVEL SECURITY`, **nenhuma** `POLICY`,
`REVOKE ALL … FROM PUBLIC, anon, authenticated` (padrão 0085:39-41) — só funções `SECURITY DEFINER`
com `SET search_path = public, pg_temp` tocam nelas. Escopo anterior (`ChatConversa`, `ChatMensagem`,
`ChatEnvio`, `ChatMidiaUso`, `ChatSetorApp`, `Aviso.link_push`) **não existe mais**.

Cabeçalho do arquivo registra, literal: "A decisão 3 do PLANO (2026-12-07) revoga, só para o
processamento de contatos do CMV, a regra 'o CPF NUNCA sai por API' da 0085 (linha 22)."

## Tabelas

### `ChatAppConfig` (linha única — setores e saudação da conexão App Motorista)

| Coluna | Tipo | Regra |
|---|---|---|
| `id` | smallint PK | `CHECK (id = 1)`; semeada `(1)` |
| `setor_ids` | int[] NOT NULL DEFAULT `'{}'` | `CHECK (cardinality(setor_ids) <= 50)` |
| `saudacao` | text | `CHECK (saudacao IS NULL OR char_length(saudacao) BETWEEN 1 AND 1000)` |
| `gravado_em` | timestamptz | última gravação aceita pelo CMV |
| `gravado_por` | text | claim `sub` |

### `ContaMotoristaCmv` (outbox: 1 linha por conta)

| Coluna | Tipo | Regra |
|---|---|---|
| `conta_motorista_id` | int PK FK → `ContaMotorista(id)` ON DELETE CASCADE | |
| `situacao` | text NOT NULL | `CHECK IN ('pendente','processando','sincronizado','erro','inelegivel','sem_telefone')` |
| `contato_ref` | text | id do contato no CMV, quando extraído (`^[0-9A-Za-z_-]{1,64}$`) |
| `cpf_pendente` | boolean NOT NULL DEFAULT false | |
| `tentativas` | smallint NOT NULL DEFAULT 0 | |
| `proxima_tentativa_em` | timestamptz NOT NULL DEFAULT now() | |
| `lease_token` / `lease_ate` | uuid / timestamptz | lease da linha (120 s) |
| `reprocessar` | boolean NOT NULL DEFAULT false | mudou durante `processando` |
| `prioridade` | smallint NOT NULL DEFAULT 1 | 1 = cadastro/alteração; 0 = carga inicial |
| `erro_codigo` | text | `CHECK IN ('CMV_INDISPONIVEL','CREDENCIAL_RECUSADA','CMV_RECUSOU','CONTATO_SEM_ID')` |
| `ultimo_push_em` | timestamptz | cooldown do push (2 min) |
| `solicitado_em` / `sincronizado_em` | timestamptz | |

Índice parcial `(prioridade DESC, proxima_tentativa_em) WHERE situacao IN ('pendente','processando')`.

### `CmvSyncControle` (linha única — lease do ciclo e saúde)

`id smallint PK CHECK (id=1)` semeada; `lease_token uuid`, `lease_ate timestamptz`,
`webhook_ultimo_em`, `push_sem_vinculo int NOT NULL DEFAULT 0`, `push_ambiguo int NOT NULL DEFAULT 0`,
`alerta_erro_em`, `alerta_erro_qtd int NOT NULL DEFAULT 0`, `alerta_webhook_em`.

### `CmvWebhookEvento` (dedupe por `eventoId`)

`evento_id text PK CHECK (char_length(evento_id) BETWEEN 1 AND 100)`, `recebido_em timestamptz NOT NULL
DEFAULT now()`. Expurgo > 7 dias pelo worker (a doc guarda entregas por 7 dias — F12/F13).

## Gatilhos (só chamam `hub_cmv_contato_enfileirar`; nunca alteram linha)

| Tabela | Evento | Conta enfileirada |
|---|---|---|
| `ContaMotorista` | `AFTER INSERT`; `AFTER UPDATE OF nome, telefone, ativo` quando algum mudou (`IS DISTINCT FROM`) | `NEW.id` |
| `EntregadorDocumento` | `AFTER INSERT OR UPDATE OF cpf` | `Entregador.motorista_id` do `entregador_id` (se não nulo) |
| `Entregador` | `AFTER INSERT OR UPDATE OF motorista_id` | `NEW.motorista_id` (se não nulo) |

Não conflitam com os `BEFORE` da 0123 (só `AFTER`, sem escrita na tabela de origem).

## Funções

Claims: `hub_jwt_cmv_sync_worker()` e `hub_jwt_cmv_webhook()` no padrão de `hub_jwt_push_worker()`
(0061:32) — o backend já emite as claims (`lib/hub-postgrest-jwt.js`, FASE 1).

| Função | Quem chama | Regra |
|---|---|---|
| `hub_cmv_contato_enfileirar(p_conta_id int)` | gatilhos, carga | upsert: `pendente`, `prioridade=1`, `tentativas=0`, `proxima_tentativa_em=now()`; se `processando`, só `reprocessar=true`. Sem GRANT. |
| `hub_cmv_contato_reivindicar(p_lease uuid, p_limite int)` | worker | 1ª linha: `IF NOT hub_jwt_cmv_sync_worker() THEN RAISE 'PERMISSAO_NEGADA' USING ERRCODE='42501'; -- guarda:G-CPF-CLAIM`. Toma o lease de ciclo (`lease_ate < now()` → grava token, `now()+120 s`; senão devolve vazio). Seleciona `pendente` + `processando` vencido `ORDER BY prioridade DESC, proxima_tentativa_em LIMIT least(p_limite,50) FOR UPDATE SKIP LOCKED`. Conta fora do grupo (`NOT hub_cnpj_do_grupo_movee(cnpj_prestador)`) → `inelegivel` (`-- guarda:G-GRUPO`); `telefone IS NULL` → `sem_telefone`; `ativo=false` → `inelegivel`; nenhuma dessas é devolvida. Demais → `processando` + lease 120 s; devolve `conta_motorista_id, nome, telefone, cpf, contato_ref`. CPF = `EntregadorDocumento.cpf` do `Entregador` ativo da conta, menor `id`. |
| `hub_cmv_contato_registrar(p_conta_id, p_lease, p_situacao, p_contato_ref, p_cpf_pendente, p_erro_codigo)` | worker | grava só se o lease da linha bate; `contato_ref = COALESCE(p_contato_ref, contato_ref)`; sucesso → `sincronizado`, zera `tentativas`, `sincronizado_em=now()`; se `reprocessar` → volta a `pendente`. Falha → `tentativas+1`, `proxima_tentativa_em = now() + least(30 s·2^(n-1), 1 h)`; 8ª falha ou `CONTATO_SEM_ID` → `erro`. |
| `hub_cmv_contato_carga_inicial()` | operador (psql, parada P6) | contas sem linha entram com `prioridade=0`, `ON CONFLICT DO NOTHING`. Sem GRANT. |
| `hub_cmv_saude()` | worker; hub (`chat_app.configurar`) | contagens por `situacao`, `cpf_pendente`, `sem_telefone`, `pedido_mais_antigo_em`, `webhook_ultimo_em`, `push_sem_vinculo`, `push_ambiguo`, carimbos `alerta_*`. Nenhuma coluna com nome/CPF/telefone/CNPJ. |
| `hub_cmv_alerta_registrar(p_lease, p_motivo, p_com_erro)` | worker | `p_motivo ∈ ('erro','webhook')`, só com o lease de ciclo. |
| `hub_cmv_expurgar()` | worker | apaga `CmvWebhookEvento` com `recebido_em < now() - 7 days`. |
| `hub_cmv_webhook_registrar(p_evento_id text, p_telefones text[], p_push boolean)` | webhook | 1ª linha exige `hub_jwt_cmv_webhook()` (`-- guarda:G-WEBHOOK-CLAIM`); `webhook_ultimo_em=now()`; `INSERT INTO "CmvWebhookEvento" … ON CONFLICT DO NOTHING` — não inseriu → `'repetido'` (`-- guarda:G-IDEMP-WEBHOOK`); `p_push=false` → `'registrado'`. Senão casa contas com `telefone = ANY(p_telefones)`, `ativo`, do grupo Movee: 0 → `push_sem_vinculo+1`, `'sem_vinculo'`; >1 → `push_ambiguo+1`, `'ambiguo'`; 1 → se `ultimo_push_em > now() - 2 min` → `'cooldown'`; senão grava `ultimo_push_em` e chama `hub_notificacao_enfileirar(v_id_empresa, 'individual', ARRAY[v_entregador], ARRAY[cnpj], 'sistema', 'Nova resposta no chat', <corpo D1>, NULL)` (empresa/entregador = `Entregador` ativo da conta, menor `id`; sem `Entregador` → `'sem_vinculo'`) → `'push'`. |
| `hub_chat_app_config()` / `hub_chat_app_config_salvar(p_setor_ids int[], p_saudacao text)` | hub | exigem `hub_adiantamento_tem_permissao('chat_app.configurar')`; `salvar` valida `cardinality ≤ 50`, ids > 0 sem repetição, saudação 1..1000 (`VALIDACAO`), grava `gravado_em=now()`, `gravado_por` = claim `sub`; devolve `{antes, depois}`. |

GRANT: `EXECUTE TO authenticated` só em `hub_cmv_contato_reivindicar`, `hub_cmv_contato_registrar`,
`hub_cmv_saude`, `hub_cmv_alerta_registrar`, `hub_cmv_expurgar`, `hub_cmv_webhook_registrar`,
`hub_chat_app_config`, `hub_chat_app_config_salvar` (a claim/permissão é conferida dentro);
`REVOKE ALL … FROM PUBLIC` em todas.

## RBAC

Módulo `chat_app` ("Chat do app"), permissão `chat_app.configurar`, vínculo ao papel `admin_entidade`
— padrão 0127:524-540, `ON CONFLICT DO NOTHING`. **Não** inserir em `ModuloEntidade` (parada do
operador). Lembrete do CLAUDE.md: `financeiro_aprovador` não herda (não se aplica — permissão é de admin).
