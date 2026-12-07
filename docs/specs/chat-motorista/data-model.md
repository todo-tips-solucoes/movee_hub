# Data Model: chat-motorista

Banco do hub. Uma migration aditiva e idempotente: `infra/hub/migrations/0136_chat_motorista.sql`
(aplicada por `infra/hub/scripts/migrate.sh`; nunca editar depois de aplicada — correção vai na 0137).
Todas as tabelas novas: **RLS ligada, nenhuma política, nenhum GRANT** — só funções `SECURITY DEFINER`
tocam nelas (padrão de `EntregadorDocumento`, 0085:39-41, e `NotificacaoMotorista`, 0068:84-86).
Toda função nova: `SET search_path = public, pg_temp`, `REVOKE ALL … FROM PUBLIC`,
`GRANT EXECUTE … TO authenticated` só nas que o PostgREST chama, e a claim exigida conferida na
primeira linha (`RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'`).

Colunas em `snake_case` (convenção do banco); DTOs da API em `camelCase` (ver plan.md §Convenções de Borda).

## Entity: ChatSetorApp (configuração de setor do app — US2)

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| setor_id | text | PK, CHECK `setor_id ~ '^[A-Za-z0-9_-]{1,64}$'` | id do Setor no CMV (`queueId` numérico no Webhook da Conexão — `api/webhooks-da-conexao.md`; guardado como texto opaco para o simulador usar `sim-*`) |
| habilitado | boolean | NOT NULL | chave "aparece no app" |
| atualizado_por | int | NOT NULL, FK `"Usuario"(id)` | quem salvou |
| atualizado_em | timestamptz | NOT NULL DEFAULT now() | |

Sem linha = setor **novo**, oculto (FR-003).

| Função | Chamador | Faz |
|---|---|---|
| `hub_chat_setor_app_listar()` | app (claim `motorista_cnpj` válida) ou hub (permissão `chat_app.configurar`) | `{setor_id, habilitado}` de todas as linhas — sem dado pessoal |
| `hub_chat_setor_app_salvar(p_alteracoes jsonb)` | hub; confere `hub_adiantamento_tem_permissao('chat_app.configurar')` | upsert de `[{setor_id, habilitado}]` (≤ 200 itens) com `atualizado_por = sub`; devolve `[{setor_id, antes, depois}]` só dos que mudaram, para a auditoria | Nome, cor e horário **não** são colunas (FR-002).
Auditoria (FR-005) em `"Auditoria"` existente via `registrarAuditoria`, uma linha por gravação com
`detalhes.alteracoes = [{setorId, antes, depois}]` (`antes = null` quando era novo).

## Entity: CmvSyncControle (lease de ciclo do processamento — FR-039-INFRA-LOCK)

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| id | smallint | PK, CHECK `id = 1` | linha única, semeada pela migration |
| lease_token | uuid | NULL | instância dona do ciclo |
| lease_ate | timestamptz | NOT NULL DEFAULT '-infinity' | ciclo livre quando `< now()` |
| webhook_ultimo_em | timestamptz | NULL | último evento autenticado do webhook (qualquer tipo) — FR-047 |
| alerta_erro_em | timestamptz | NULL | último e-mail do motivo "contas com erro" |
| alerta_erro_qtd | int | NOT NULL DEFAULT 0 | `com_erro` no momento do último alerta (alerta só se aumentar) |
| alerta_webhook_em | timestamptz | NULL | último e-mail do motivo "webhook silencioso" |
| alerta_midia_em | timestamptz | NULL | último e-mail do motivo "armazenamento de fotos" |

## Entity: ContaMotoristaCmv (canal do motorista no CMV + pedido de sincronização — US3)

Uma linha por conta: é ao mesmo tempo o vínculo conta→contato (FR-029) e o pedido pendente
consolidado (FR-027). Ver research.md Decision 4.

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| conta_motorista_id | int | PK, FK `"ContaMotorista"(id)` ON DELETE CASCADE | |
| contato_ref | text | NULL, CHECK length ≤ 128 | `id` do contato no CMV, usado só por `POST /api/contact/update` (`api/api-atualizar-contato.md`). A resposta de `POST /api/contacts` não está documentada: fica NULL até o CMV documentá-la (contrato §5). Nunca exposto ao app. A **chave externa** `conta-motorista-<conta_motorista_id>` é derivada, não é coluna (FR-051) |
| situacao | text | NOT NULL DEFAULT 'pendente', CHECK IN ('pendente','processando','sincronizado','erro','inelegivel') | |
| reprocessar | boolean | NOT NULL DEFAULT false | evento chegou com a linha `processando` |
| tentativas | smallint | NOT NULL DEFAULT 0 | zera a cada sucesso ou novo evento |
| proxima_tentativa_em | timestamptz | NOT NULL DEFAULT now() | backoff `min(30 s·2^(n-1), 1 h)` |
| erro_codigo | text | NULL, CHECK IN ('CMV_INDISPONIVEL','CMV_RECUSOU','CREDENCIAL_RECUSADA','CONTRATO_A_CONFIRMAR','DADOS_INVALIDOS') | enum fixo, sem texto do CMV (FR-030) |
| cpf_pendente | boolean | NULL | estado do último nome enviado; NULL = nunca sincronizado |
| lease_token | uuid | NULL | |
| lease_ate | timestamptz | NULL | lease da linha (120 s) |
| solicitado_em | timestamptz | NOT NULL DEFAULT now() | último evento |
| prioridade | smallint | NOT NULL DEFAULT 1, CHECK IN (0,1) | 1 = evento de cadastro/nome/CPF; 0 = carga inicial (SC-005 durante a carga) |
| sincronizado_em | timestamptz | NULL | |

Índices: `(prioridade DESC, proxima_tentativa_em) WHERE situacao = 'pendente'` (reivindicação); `(situacao)` (resumo
do hub).

### State Transitions

```
(evento: cadastro/nome/CPF/vínculo)  → pendente
pendente     → processando   (reivindicado no ciclo, lease)
processando  → sincronizado  (CMV ok; se reprocessar=true → pendente)
processando  → pendente      (falha, tentativas < 8; proxima_tentativa_em com backoff)
processando  → erro          (8ª falha — FR-031)
processando  → inelegivel    (conta fora do grupo Movee — research Decision 7)
processando  → pendente      (lease vencido: retomada no próximo ciclo)
sincronizado | erro | inelegivel → pendente   (novo evento; zera tentativas)
```

### Funções

| Função | Chamador / claim | Faz |
|---|---|---|
| `hub_cmv_contato_enfileirar(p_conta_id int)` | só gatilhos e funções internas (`REVOKE` total) | upsert por PK com `prioridade = 1`; se `processando`, marca `reprocessar` |
| gatilhos (research Decision 4) | — | chamam a função acima |
| `hub_cmv_contato_reivindicar(p_lease_token uuid, p_limite int)` | worker, `hub_jwt_cmv_sync_worker()` | lease de ciclo; elegibilidade; devolve `conta_motorista_id, nome, cpf, contato_ref, tentativas` — **única função que devolve CPF** |
| `hub_cmv_contato_reivindicar_conta(p_conta_id int, p_lease_token uuid)` | worker (`garantirCanal`) | mesma saída, só a conta pedida; se já `sincronizado` devolve `contato_ref` sem CPF |
| `hub_cmv_contato_registrar(p_conta_id, p_lease_token, p_situacao, p_contato_ref, p_cpf_pendente, p_erro_codigo)` | worker | grava só se o lease bate; aplica backoff/limite de 8; `p_contato_ref` NULL preserva o valor gravado (`COALESCE`) |
| `hub_cmv_contato_resumo()` | hub; RPC confere `hub_adiantamento_tem_permissao('chat_app.configurar')` (0067 — apesar do nome, é a checagem genérica permissão×entidade ativa) | `{com_canal, na_fila, com_erro, cpf_pendente}` — contagens, nunca CPF |
| `hub_cmv_contato_carga_inicial()` | operador, `psql` como dono (sem GRANT) | `INSERT … (prioridade 0) SELECT id FROM "ContaMotorista" ON CONFLICT DO NOTHING` (FR-032) |
| `hub_cmv_monitoracao()` | worker (`hub_jwt_cmv_sync_worker()`) e hub (permissão `chat_app.configurar`) | contagens do resumo + `pedido_mais_antigo_em` (min `solicitado_em` de `pendente`), `webhook_ultimo_em`, `ultima_msg_motorista_em`, `midia_uso_bytes` e os carimbos `alerta_*` — nunca CPF |
| `hub_cmv_alerta_registrar(p_lease_token uuid, p_motivo text, p_com_erro int)` | worker | grava o carimbo do motivo (`erro`/`webhook`/`midia`) só se o lease de ciclo bate |

`com_canal` = `situacao='sincronizado'`; `na_fila` = `pendente|processando`; `com_erro` = `erro`;
`cpf_pendente` = `sincronizado AND cpf_pendente`. `inelegivel` não entra em nenhuma contagem.

## Entity: ChatConversa (US1)

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| id | bigserial | PK | |
| conta_motorista_id | int | NOT NULL, FK `"ContaMotorista"(id)` ON DELETE CASCADE | resolvida da claim `motorista_cnpj` |
| setor_id | text | NOT NULL, mesmo CHECK de `ChatSetorApp` | id, nunca nome (FR-017) |
| atendimento_ref | text | NULL, length ≤ 128 | `ticketId` devolvido pela entrega (contrato §1) = `chamadoId` do webhook (`api/webhooks-da-conexao.md`) |
| encerrada_em | timestamptz | NULL | último encerramento informado |
| ultima_mensagem_id | bigint | NULL | para a prévia da lista |
| ultima_mensagem_em | timestamptz | NULL | ordenação da lista |
| criada_em | timestamptz | NOT NULL DEFAULT now() | |

`UNIQUE (conta_motorista_id, setor_id)` (FR-016). Índices: `(conta_motorista_id, ultima_mensagem_em
DESC)`; `UNIQUE (atendimento_ref) WHERE atendimento_ref IS NOT NULL` (o webhook resolve a conversa
pelo atendimento).

## Entity: ChatMensagem (US1)

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| id | bigserial | PK | cursor monotônico do `?desde`/`?antes` |
| conversa_id | bigint | NOT NULL, FK `"ChatConversa"(id)` ON DELETE CASCADE | |
| autor | text | NOT NULL, CHECK IN ('motorista','equipe','sistema') | |
| autor_nome | text | NULL, length ≤ 80 | nome exibível do atendente (equipe/sistema) |
| sistema_codigo | text | NULL, CHECK IN ('novo_atendimento','encerrado') | só quando `autor='sistema'` |
| texto | text | NULL, CHECK length ≤ 4000; motorista: 1..2000 | texto exibido de sistema é montado na leitura |
| midia_chave | text | NULL, CHECK `~ '^[0-9]+/[0-9a-f-]{36}$'` | caminho relativo gerado no servidor |
| midia_mime | text | NULL, CHECK IN ('image/jpeg','image/png','image/webp') | |
| cmv_mensagem_id | text | NULL, UNIQUE | motorista: `mensagemId` da entrega (contrato §1); equipe: `mensagem.id` do aviso (nunca `mensagem.wid` — a doc diz que ele não serve para descartar repetido). Idempotência do webhook (FR-019/FR-040-INFRA-IDEMP) |
| lida_em | timestamptz | NULL | leitura pelo motorista (só `equipe`/`sistema`) |
| criada_em | timestamptz | NOT NULL | horário do CMV quando vier no evento; senão `now()` |

CHECKs de coerência: `motorista` exige `texto` ou `midia_chave`; `sistema` exige `sistema_codigo`.
Índices: `(conversa_id, id)`; `(conversa_id) WHERE autor <> 'motorista' AND lida_em IS NULL`
(não lidas — FR-022). Sem chave de idempotência para encerramento: o encerramento só grava se
`encerrada_em` ainda não estiver marcada para o mesmo `atendimento_ref`.

Mensagem do motorista **só é gravada depois** de o CMV confirmar o envio (FR-024), já com
`cmv_mensagem_id` — o eco do webhook cai no `UNIQUE` e não duplica.

### Funções do app (claim `motorista_cnpj`, conta resolvida por `"ContaMotorista".cnpj_prestador`)

| Função | Faz |
|---|---|
| `hub_chat_conversas()` | lista da conta: setor_id, prévia (texto truncado 80 ou "Foto"), última data, não lidas, encerrada |
| `hub_chat_mensagens(p_setor_id, p_desde bigint, p_antes bigint, p_limite int)` | página (≤ 100) por cursor; `p_desde` = mensagens com `id > p_desde` |
| `hub_chat_marcar_lidas(p_setor_id, p_ate bigint)` | `lida_em = now()` nas mensagens da equipe/sistema `≤ p_ate` |
| `hub_chat_midia(p_mensagem_id bigint)` | `{midia_chave, midia_mime}` só se a mensagem é de conversa da conta |
| `hub_chat_envio_iniciar(p_setor_id, p_chave uuid)` | **substitui `hub_chat_conversa_preparar`** (uma ida ao banco): confere `ChatSetorApp.habilitado = true` (senão `SETOR_INDISPONIVEL` — vale na hora em todas as instâncias), cria (upsert) a conversa, reserva a chave em `ChatEnvio` e devolve `{conversa_id, conta_motorista_id, acao, mensagem_id, midia_uso_bytes}` com `acao` = `enviar`, `ja_enviada` ou `em_andamento` (regras em §ChatEnvio). Não devolve atendimento: quem escolhe/abre o ticket é o CMV na entrega (contrato §1) |
| `hub_chat_envio_encerrar(p_chave uuid, p_resultado text)` | `descartar` apaga a reserva (falha sem envio); `incerto` marca reenvio permitido (timeout) |
| `hub_chat_mensagem_registrar_envio(p_conversa_id, p_chave, p_atendimento_ref, p_ticket_criado, p_texto, p_midia_chave, p_midia_mime, p_midia_bytes, p_cmv_mensagem_id)` | na mesma transação: se `p_ticket_criado` e a conversa já tinha `atendimento_ref` diferente, insere antes a mensagem `sistema/novo_atendimento`; solta o mesmo `atendimento_ref` de outra conversa **da mesma conta** (a equipe transferiu o ticket de Setor — aviso `action_from_user`, `api/webhooks-da-conexao.md` — e o CMV o reaproveitou no Setor novo; sem isso o `UNIQUE (atendimento_ref)` quebraria); grava `atendimento_ref = p_atendimento_ref` e `encerrada_em = NULL`; insere a mensagem do motorista; marca `ChatEnvio` `confirmado` com `mensagem_id`; atualiza `ultima_mensagem_*`. Devolve `{mensagem_id, novo_atendimento boolean}`. **Substitui `hub_chat_atendimento_definir`** (o ticket só é conhecido depois da entrega — uma RPC a menos por envio) |

**Posse em toda função do app (BOLA — gate owasp M1)**: as funções que recebem `p_conversa_id` ou
`p_mensagem_id` (`hub_chat_mensagem_registrar_envio`, `hub_chat_midia`)
conferem, na mesma consulta, que a conversa pertence à conta resolvida da claim `motorista_cnpj`;
caso contrário levantam `CONVERSA_NAO_ENCONTRADA` (mesma resposta de "não existe" — sem oráculo).
Claim ausente ou fora de `^[0-9]{14}$` → `PERMISSAO_NEGADA`.

### Funções do webhook (claim `hub_cmv_webhook`)

| Função | Faz |
|---|---|
| `hub_chat_evento_registrar(p_tipo, p_atendimento_ref, p_setor_id, p_chave_externa, p_cmv_mensagem_id, p_autor_nome, p_texto, p_midia_chave, p_midia_mime, p_midia_bytes, p_ocorrido_em)` | Toda chamada atualiza `CmvSyncControle.webhook_ultimo_em` (inclusive `p_tipo='ignorado'`, que só faz isso). **Resolução da conversa**: por `atendimento_ref = p_atendimento_ref` (`chamadoId`); se não achar e vierem `p_chave_externa` (`contato.externalId`, contrato §3 — aguarda entrega do CMV) e `p_setor_id` (`queueId`), pela conversa `(conta da chave, setor)`, gravando nela o `atendimento_ref`; senão → `desconhecido`, nada gravado. Se vier `p_chave_externa`, ela precisa ser `'conta-motorista-'||conta_motorista_id` da conversa resolvida; divergência → `divergente`, nada gravado (gate owasp M5). `mensagem`: insere `ON CONFLICT (cmv_mensagem_id) DO NOTHING`; **só se inseriu e a conta está `ativo`** (FR-049) chama `hub_notificacao_enfileirar(…, p_canal => 'chat')` e devolve `aviso_id`. `encerramento`: marca `encerrada_em` + mensagem `encerrado`. |

## Entity: ChatEnvio (idempotência do envio do app — FR-043/FR-044)

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| chave | uuid | PK | gerada no aparelho por rascunho |
| conversa_id | bigint | NOT NULL, FK `"ChatConversa"(id)` ON DELETE CASCADE | chave de outra conversa/conta → `CHAVE_INVALIDA` |
| situacao | text | NOT NULL, CHECK IN ('enviando','confirmado','incerto') | |
| mensagem_id | bigint | NULL, FK `"ChatMensagem"(id)` ON DELETE CASCADE | preenchido em `confirmado` |
| atualizado_em | timestamptz | NOT NULL DEFAULT now() | |

Regras de `hub_chat_envio_iniciar`: sem linha → insere `enviando`, `acao=enviar`; `confirmado` →
`ja_enviada` + `mensagem_id`; `enviando` com `atualizado_em > now() - 30 s` → `em_andamento`;
`enviando` mais antigo ou `incerto` → volta a `enviando` (`atualizado_em = now()`), `acao=enviar`.
Linhas `confirmado` com mais de 7 dias são apagadas pelo ciclo do worker (`hub_chat_envio_expurgar()`,
claim do worker) — a deduplicação só precisa cobrir reenvio de rascunho.

## Entity: ChatMidiaUso (teto de armazenamento — FR-048)

| Field | Type | Constraints | Notes |
|-------|------|-------------|-------|
| id | smallint | PK, CHECK `id = 1` | linha única semeada pela migration |
| bytes | bigint | NOT NULL DEFAULT 0, CHECK `bytes >= 0` | soma de `ChatMensagem.midia_bytes` |

Mantida por gatilho `AFTER INSERT OR DELETE` em `ChatMensagem` (só quando `midia_bytes` não é nulo).
`ChatMensagem` ganha `midia_bytes int NULL CHECK (midia_bytes BETWEEN 1 AND 5242880)`, obrigatório
quando `midia_chave` não é nulo. `ponytail:` linha única quente — volume de fotos do chat é baixo;
trocar por contador particionado se o gatilho aparecer em espera de lock.

## Alterações em objetos existentes (aditivas)

| Objeto | Mudança | Por quê |
|---|---|---|
| `"Aviso"` | coluna `link_push text NULL` + CHECK (mesma allowlist de link da 0127:354-361 + `^/chat/[A-Za-z0-9_-]{1,64}$`); `aviso_categoria_chk` ganha `chat` | push com deep link (research Decision 11) |
| `hub_notificacao_enfileirar` | `DROP` da assinatura de 8 args + `CREATE` com 9º arg `p_canal text DEFAULT 'caixa'`; `REVOKE … FROM PUBLIC` repetido | `'chat'` não grava `NotificacaoMotorista` e preenche `link_push`; chamadores atuais (adiantamento, campanhas) não mudam |
| `hub_jwt_cmv_sync_worker()`, `hub_jwt_cmv_webhook()` | funções novas, `COALESCE((current_setting('request.jwt.claims', true)::jsonb ->> '<claim>')::boolean, false)` | mesmo padrão de `hub_jwt_push_worker()` (0061:32) |
| `"Modulo"`/`"Permissao"`/`"PapelPermissao"` | módulo `chat_app` ("Chat do app"), permissão `chat_app.configurar` para `admin_entidade` | padrão 0127:524-540; habilitar em `ModuloEntidade` é passo do operador |
| gatilhos em `"ContaMotorista"`, `"EntregadorDocumento"`, `"Entregador"` | `AFTER`, `FOR EACH ROW`, só chamam `hub_cmv_contato_enfileirar` | outbox (Decision 4) — não alteram a linha, não interferem nos gatilhos da 0123 (que são `BEFORE` ou de outra finalidade) |

Cabeçalho da 0136 registra: a decisão 3 do PLANO revoga, **só para o processamento de canais**, a
regra "o CPF NUNCA sai por API" da 0085 (linha 22).

## Relationships

- `ContaMotorista` 1:0..1 `ContaMotoristaCmv` via `conta_motorista_id`
- `ContaMotorista` 1:N `ChatConversa` via `conta_motorista_id` (uma por setor)
- `ChatConversa` 1:N `ChatMensagem` via `conversa_id`
- `ChatSetorApp`/`ChatConversa`/`ChatMensagem` → setor do CMV por `setor_id` (sem FK: o setor vive no CMV)
- `ChatMensagem` (equipe) 1:0..1 `Aviso` (canal `chat`) — sem FK; o vínculo é a transação do webhook
