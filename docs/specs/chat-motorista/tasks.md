# Tarefas Chat do Motorista - chat-motorista

Escopo: backlog executável da feature `chat-motorista` (spec.md, plan.md, data-model.md, contracts/,
quickstart.md e o adendo pós-checklist do plan): porta única do CMV com simulador, cache de setores,
fila de canais por gatilho com worker único, rotas do app/hub/webhook, telas do app motorista e do hub,
monitoração com alerta por e-mail, testes (unit, banco, integração, E2E), controle negativo, revisão
adversarial e, por último, o adaptador real do CMV (bloqueado pela entrega, pelo CMV, da API do lado
do cliente — `docs/plans/chat-motorista/CONTRATO-API-CMV-CLIENTE.md`).

**Realinhamento 2026-12-07 (onda de planejamento, Opus):** as FASES 2–10 foram reescritas contra a
documentação oficial do CMV (skill `cmv-api`; fatos e fontes em spec.md §Realinhamento e research.md
Decision 16). Mudanças de desenho já fechadas aqui: porta com `salvarContato`/`entregarMensagem`/
`entregarImagem` (sem `abrirAtendimento`), identidade por chave externa `conta-motorista-<id>`,
webhook autenticado por HMAC `X-Assinatura-Conexao`, normalizador único no formato documentado
(simulador emite o mesmo formato), sem evento `setor_alterado`, `hub_chat_atendimento_definir`
fundida em `hub_chat_mensagem_registrar_envio`.

**Legenda de status:**
- `[ ]` Pendente
- `[~]` Em andamento
- `[x]` Concluido
- `[!]` Bloqueado

**Legenda de criticidade:**
- `[C]` Critico - Impacto financeiro direto ou bloqueante
- `[A]` Alto - Funcionalidade essencial
- `[M]` Medio - Necessario mas sem urgencia imediata

---

## Regras para quem executa (valem para TODAS as subtarefas)

Este backlog é plano fechado: cada subtarefa diz arquivo, função, contrato, teste e critério de aceite.
Quem executa **não decide desenho**; se algo aqui contradizer o código vivo, pare e registre Decisão
(não improvise). Abreviações de caminho: `B` = `app_homologacao/backend`, `M` =
`app_homologacao/frontend_motorista`, `V` = `app_homologacao/frontend_v2`, `MIG` =
`infra/hub/migrations`, `T` = `infra/hub/testes`, `EV` = `docs/specs/chat-motorista/evidencias`.

1. **Ancorar todo comando** com `cd /var/lib/envioMassa_homologacao/<dir> && …` (o cwd da tool Bash
   persiste e trava a guarda `session-scope`).
2. **Nada em produção**: nenhum `docker service update`, nenhuma escrita em `pgadmin_db`/`chatmasterveloz`,
   nenhum acesso ao CMV real. Ambiente de teste = `hub-test-*` pelos drivers de `T`. Nenhum envio ao
   remoto, PR, merge ou deploy.
3. **Teste novo do backend** entra em `B/package.json` → `scripts.test`; se o nome começa com `hub-`,
   também em `scripts.test:hub:unit`; teste sem prefixo `hub-` é declarado em `HUB_SEM_PREFIXO` ou
   `NAO_HUB` de `B/scripts/checar-testes-orfaos.js`. `npm test` roda o verificador como `pretest`.
4. **Teste novo do app motorista** (`M/lib/*.test.ts`) entra na lista do `scripts.test` de
   `M/package.json` (roda com `node --experimental-strip-types --test`; imports relativos com
   extensão `.ts`, como `M/lib/erros-adiantamento.ts`). `V` usa vitest (descoberta automática).
5. **Marcadores de guarda**: toda linha que implementa uma regra de segurança listada na tarefa 9.2
   leva o comentário `// guarda:<ID>` (JS/TS) ou `-- guarda:<ID>` (SQL) **na mesma linha** — é por ele
   que o controle negativo acha a linha. IDs fixos: `G-SETOR-CACHE`, `G-SETOR-DB`, `G-POSSE`,
   `G-WEBHOOK-AUTH`, `G-WEBHOOK-CONTATO`, `G-IDEMP-WEBHOOK`, `G-CPF-CLAIM`, `G-MAGIC`, `G-PATH`,
   `G-LIMITE-MIDIA`, `G-ATIVO-PUSH`, `G-HTTPS`, `G-SIMULADOR-PROD`, `G-CHAVE-ENVIO`.
6. **Logs**: nunca objeto de erro HTTP, corpo, cabeçalho, nome de contato, CPF, CNPJ ou texto de
   mensagem; só `operacao`, `tipo`, `codigo`, `status`, ids numéricos internos.
7. **git**: `git add` por caminho explícito (nunca `-A`/`.`); conferir e reverter
   `package-lock.json` reescrito pelo container do Playwright; mensagem Conventional Commits com
   trailers `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` e
   `Claude-Session: https://claude.ai/code/session_01EqX9VtuLtGY5T6Dj6PyidK`.
8. **Textos de UI** literais vêm de spec.md (US1–US3, Edge Cases, FR-007/FR-023/FR-025/FR-033) e da
   tabela "Textos do app por código" de `contracts/motorista-chat.md`; não inventar redação.
9. **Fatos do CMV** só de `contracts/cmv-porta.md` (que cita o artigo de cada um); nenhum campo,
   endpoint ou cabeçalho fora dele (Constitution VI). O corpo do webhook carrega o Token da Conexão:
   nunca logar nem guardar o corpo inteiro.

---

## FASE 1 - Fundacao: baseline e extracoes sem mudanca de comportamento

### 1.1 Baseline dos gates antes de qualquer codigo `[A]`

Ref: CLAUDE.md §Rito do ciclo git etapa 1 (lint comparado com a baseline)

- [x] 1.1.1 Criar `EV/` e gravar `EV/baseline.md` com, para `V` e `M`: saída resumida de `npm run lint` (contagem de erros e avisos por regra), `npx tsc --noEmit` (contagem de erros) e, para `B`, `V`, `M`: número de testes/falhas de `npm test`; registrar `git rev-parse --short HEAD`. Aceite: arquivo com as 3 seções e números; nenhum código alterado.
- [x] 1.1.2 Conferir `df -h /` (abortar build se < 20 GB livres) e `swapon --show`; anotar em `EV/baseline.md`. Aceite: valores anotados; nenhum build pesado rodado se disco < 20 GB.
- [x] 1.1.3 Commit `docs(chat-motorista): baseline de gates` só com `EV/baseline.md`. Aceite: `git show --stat HEAD` lista um arquivo.

### 1.2 Extrair `lib/imagem.js` de `lib/campanha-dto.js` `[A]`

Ref: plan.md §Reaproveitamento; research.md Decision 12

- [x] 1.2.1 Criar `B/lib/imagem.js` movendo `detectarImagem` e `enviarFoto` de `B/lib/campanha-dto.js` (linhas ~309-425) sem mudar lógica; nova assinatura `detectarImagem(buf, maxBytes)` (o teto antes fixo vira parâmetro obrigatório) e `enviarFoto(res, { buffer, mime, maxAgeSegundos = 300 })` mantendo `X-Content-Type-Options: nosniff` e `Cache-Control: private, max-age=<maxAgeSegundos>`. Exportar `{ detectarImagem, enviarFoto, MIMES_IMAGEM }`.
- [x] 1.2.2 Em `B/lib/campanha-dto.js`, importar de `./imagem` e reexportar `detectarImagem` como `(buf) => detectarImagem(buf, 512000)` e `enviarFoto` com o shape de chamada que os chamadores de campanhas já usam (comportamento idêntico). Aceite: `grep -n "function detectarImagem" B/lib/campanha-dto.js` vazio.
- [x] 1.2.3 Criar `B/tests/hub-imagem-unit.test.js`: JPEG/PNG/WebP reais por magic bytes → mime correto; PDF, GIF, MP4 e texto com extensão `.jpg` → `null`; buffer acima de `maxBytes` → `null`; `enviarFoto` grava os 2 cabeçalhos. Registrar em `test` e `test:hub:unit`.
- [x] 1.2.4 Rodar `B: npm test`; `tests/campanha-dto-unit.test.js` e `hub-campanhas-rotas-unit` passam sem alteração. Aceite: 0 falhas novas vs `EV/baseline.md`.

### 1.3 Extrair `lib/hub-rota.js` (contexto de rota do hub) `[A]`

Ref: research.md Decision 13; contracts/hub-chat-app.md

- [x] 1.3.1 Criar `B/lib/hub-rota.js` com cópia fiel de `resolverContexto(req, res, permissao)` e `rota(rotulo, permissao, fn, { escrita, extras })` de `B/routes/hub-campanhas.js:54-101`, parametrizando o que é específico de campanhas (módulo, limitador de escrita) por argumento de fábrica `criarRota({ modulo, limiteEscrita, exigirGrupoMovee })`. `exigirGrupoMovee: true` aplica `mesmoGrupoQue(entidadeAtiva, 6, {})` (de `B/routes/grupo.js`) e responde 403 `{erro:'FORA_DO_GRUPO_MOVEE'}`.
- [x] 1.3.2 NÃO migrar `hub-campanhas.js` nem as outras 10 cópias (fora do escopo declarado). Aceite: `git diff --stat B/routes/` vazio nesta tarefa.
- [x] 1.3.3 Criar `B/tests/hub-rota-unit.test.js` com stubs de `req/res`: sem entidade ativa → 400 `ENTIDADE_NAO_SELECIONADA`; sem permissão na entidade → 403 `PERMISSAO_NEGADA`; entidade fora do grupo com `exigirGrupoMovee` → 403 `FORA_DO_GRUPO_MOVEE`; caminho feliz chama `fn` com o contexto. Registrar em `test` e `test:hub:unit`.

### 1.4 Claims de servico novas no JWT do PostgREST `[C]`

Ref: data-model.md §Alterações (claims); research.md Decision 6

- [x] 1.4.1 Em `B/lib/hub-postgrest-jwt.js` → `generateHubPostgrestJWT`, aceitar `claims.cmvSyncWorker === true` → claim `hub_cmv_sync_worker: true` e `claims.cmvWebhook === true` → `hub_cmv_webhook: true`, no mesmo padrão de `hubPushWorker` (linhas ~110-120) e com JSDoc dizendo o único módulo emissor (`lib/cmv-contato-sync.js` e `routes/cmv-webhook.js`).
- [x] 1.4.2 Em `B/tests/hub-postgrest-jwt-unit.test.js` acrescentar casos: cada claim nova aparece só com `=== true`; valor `'true'` (string) não emite. Aceite: suíte passa.
- [x] 1.4.3 Commit `refactor(hub): extrai imagem e hub-rota; claims do chat` com os arquivos das tarefas 1.2-1.4.

---

## FASE 2 - Migration 0136 (banco do hub)

Ref: data-model.md (integral); plan.md §Segurança; arquivo único `MIG/0136_chat_motorista.sql`, idempotente
(`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP … IF EXISTS` antes de recriar constraint). Padrões a copiar:
RLS sem política/sem GRANT (0085:39-41), claim de worker (0061:32), módulo/permissão (0127:524-540).

### 2.1 Cabecalho, tabelas e constraints `[C]`

- [ ] 2.1.1 Cabeçalho do arquivo: objetivo, referência a `docs/specs/chat-motorista/`, e o registro literal "A decisão 3 do PLANO (2026-12-07) revoga, só para o processamento de canais do CMV, a regra 'o CPF NUNCA sai por API' da 0085 (linha 22)".
- [ ] 2.1.2 Criar `ChatSetorApp`, `CmvSyncControle` (com `webhook_ultimo_em`, `alerta_erro_em`, `alerta_erro_qtd`, `alerta_webhook_em`, `alerta_midia_em`; semear `id=1`), `ContaMotoristaCmv` (com `prioridade`), `ChatConversa`, `ChatMensagem` (com `midia_bytes`), `ChatEnvio`, `ChatMidiaUso` (semear `id=1, bytes=0`) exatamente com colunas, CHECKs, FKs e índices de data-model.md.
- [ ] 2.1.3 Para cada tabela nova: `ENABLE ROW LEVEL SECURITY`, nenhuma `POLICY`, `REVOKE ALL … FROM PUBLIC, anon, authenticated`.
- [ ] 2.1.4 Gatilho `chat_midia_uso_trg` `AFTER INSERT OR DELETE ON "ChatMensagem" FOR EACH ROW WHEN (midia_bytes IS NOT NULL)` atualizando `ChatMidiaUso.bytes` (+/-), com comentário `ponytail:` do data-model.
- [ ] 2.1.5 `"Aviso"`: `ADD COLUMN IF NOT EXISTS link_push text`; CHECK `aviso_link_push_chk` com a allowlist viva de link (copiar o padrão de `notificacaomotorista_link_chk` em 0127:354-361) + `^/chat/[A-Za-z0-9_-]{1,64}$`; recriar `aviso_categoria_chk` (definição viva em 0068) acrescentando `chat`.

### 2.2 Setores do app, modulo e permissao `[A]`

- [ ] 2.2.1 Funções `hub_jwt_cmv_sync_worker()` e `hub_jwt_cmv_webhook()` no padrão de `hub_jwt_push_worker()` (0061:32).
- [ ] 2.2.2 `hub_chat_setor_app_listar()` `SECURITY DEFINER`: permitido se claim `motorista_cnpj` casa `^[0-9]{14}$` OU `hub_adiantamento_tem_permissao('chat_app.configurar')`; senão `PERMISSAO_NEGADA` (42501). Devolve `setof (setor_id, habilitado)`.
- [ ] 2.2.3 `hub_chat_setor_app_salvar(p_alteracoes jsonb)`: exige a permissão; valida 1..200 itens, `setor_id` no formato do CHECK, sem repetição (senão `VALIDACAO`); upsert com `atualizado_por` = claim `sub`; devolve `jsonb` `[{setor_id, antes, depois}]` só dos que mudaram (`antes=null` se não havia linha).
- [ ] 2.2.4 Módulo `chat_app` ("Chat do app"), permissão `chat_app.configurar`, vínculo ao papel `admin_entidade` — padrão 0127:524-540, `ON CONFLICT DO NOTHING`. NÃO inserir em `ModuloEntidade` (passo do operador).
- [ ] 2.2.5 `REVOKE ALL … FROM PUBLIC` + `GRANT EXECUTE … TO authenticated` nas duas funções desta tarefa; `SET search_path = public, pg_temp` em todas.

### 2.3 Fila de canais: outbox, reivindicacao, CPF e monitoracao `[C]`

Ref: data-model.md §ContaMotoristaCmv; research.md Decisions 4, 5, 7, 8

- [ ] 2.3.1 `hub_cmv_contato_enfileirar(p_conta_id int)`: upsert em `ContaMotoristaCmv` (`situacao='pendente'`, `prioridade=1`, `tentativas=0`, `proxima_tentativa_em=now()`, `solicitado_em=now()`); se a linha está `processando`, só marca `reprocessar=true`. `REVOKE ALL FROM PUBLIC` sem GRANT.
- [ ] 2.3.2 Gatilhos `AFTER … FOR EACH ROW` que só chamam a função acima: `ContaMotorista` `AFTER INSERT` e `AFTER UPDATE OF nome` (quando `nome` mudou); `EntregadorDocumento` `AFTER INSERT OR UPDATE OF cpf` → conta = `"Entregador".motorista_id` do `entregador_id` (se não nulo); `Entregador` `AFTER INSERT OR UPDATE OF motorista_id` → novo `motorista_id` se não nulo. Nenhum gatilho altera linha nem conflita com os `BEFORE` da 0123.
- [ ] 2.3.3 `hub_cmv_contato_reivindicar(p_lease_token uuid, p_limite int)`: primeira linha `IF NOT hub_jwt_cmv_sync_worker() THEN RAISE … 'PERMISSAO_NEGADA'` com `-- guarda:G-CPF-CLAIM`; toma o lease de ciclo em `CmvSyncControle` (`lease_ate < now()` → grava token e `now()+120 s`; senão devolve vazio); seleciona `pendente` (e `processando` com `lease_ate` vencido) `ORDER BY prioridade DESC, proxima_tentativa_em` `LIMIT least(p_limite,50)` `FOR UPDATE SKIP LOCKED`; conta fora do grupo (`NOT hub_cnpj_do_grupo_movee(cnpj_prestador)`) → `inelegivel` e não devolve; demais → `processando` + lease da linha 120 s; devolve `conta_motorista_id, nome, cpf, contato_ref, tentativas`. CPF = `EntregadorDocumento.cpf` do `Entregador` com `motorista_id = conta` e `ativo`, menor `id`.
- [ ] 2.3.4 `hub_cmv_contato_reivindicar_conta(p_conta_id int, p_lease_token uuid)`: mesma claim e elegibilidade, só a conta pedida; `sincronizado` → devolve `contato_ref` com `cpf` nulo e `situacao='sincronizado'`; linha com lease de outro dono vigente → `situacao='ocupado'`; sem linha → cria e reivindica.
- [ ] 2.3.5 `hub_cmv_contato_registrar(p_conta_id, p_lease_token, p_situacao, p_contato_ref, p_cpf_pendente, p_erro_codigo)`: grava só se o lease da linha bate; `contato_ref = COALESCE(p_contato_ref, contato_ref)` (a resposta de criar contato no CMV não é documentada e pode vir sem id); sucesso → `sincronizado`, zera `tentativas`, `sincronizado_em=now()`, e se `reprocessar` → volta a `pendente` com `reprocessar=false`; falha → `tentativas+1`, `proxima_tentativa_em = now() + least(30 s·2^(n-1), 1 h)`, na 8ª → `erro`; `erro_codigo` só do enum.
- [ ] 2.3.6 `hub_cmv_contato_resumo()` e `hub_cmv_monitoracao()`: liberadas para a claim do worker OU a permissão `chat_app.configurar`; contagens conforme data-model.md; `monitoracao` acrescenta `pedido_mais_antigo_em`, `webhook_ultimo_em`, `ultima_msg_motorista_em` (max `criada_em` de `autor='motorista'`), `midia_uso_bytes` e os carimbos `alerta_*`. Nenhuma coluna com CPF/nome/CNPJ.
- [ ] 2.3.7 `hub_cmv_alerta_registrar(p_lease_token, p_motivo, p_com_erro)` (motivo ∈ `erro|webhook|midia`, só com o lease de ciclo); `hub_chat_envio_expurgar()` (claim do worker; apaga `ChatEnvio` `confirmado` com `atualizado_em < now() - 7 days`); `hub_cmv_contato_carga_inicial()` (`prioridade 0`, `ON CONFLICT DO NOTHING`, sem GRANT, só dono).

### 2.4 Funcoes do app (conversa, envio idempotente, leitura, midia) `[C]`

Ref: data-model.md §Funções do app, §ChatEnvio; contracts/motorista-chat.md

- [ ] 2.4.1 Helper interno `hub_chat_conta_da_claim()` (sem GRANT): claim `motorista_cnpj` fora de `^[0-9]{14}$` → `PERMISSAO_NEGADA`; resolve `"ContaMotorista".id` por `cnpj_prestador`; inexistente → `PERMISSAO_NEGADA`.
- [ ] 2.4.2 `hub_chat_envio_iniciar(p_setor_id text, p_chave uuid)`: `IF NOT EXISTS (… "ChatSetorApp" WHERE setor_id=p_setor_id AND habilitado) THEN RAISE 'SETOR_INDISPONIVEL'` com `-- guarda:G-SETOR-DB`; upsert de `ChatConversa`; regras de `ChatEnvio` do data-model (chave de outra conversa → `CHAVE_INVALIDA` com `-- guarda:G-CHAVE-ENVIO`); devolve `conversa_id, conta_motorista_id, acao, mensagem_id, midia_uso_bytes` (sem atendimento: o CMV escolhe o ticket na entrega).
- [ ] 2.4.3 `hub_chat_envio_encerrar(p_chave, p_resultado)` (`descartar` apaga; `incerto` marca), com posse conferida pela conta da claim.
- [ ] 2.4.4 `hub_chat_mensagem_registrar_envio(p_conversa_id, p_chave, p_atendimento_ref, p_ticket_criado, p_texto, p_midia_chave, p_midia_mime, p_midia_bytes, p_cmv_mensagem_id)` exatamente como data-model (§Funções do app): posse da conversa conferida na mesma consulta (`-- guarda:G-POSSE`), falha → `CONVERSA_NAO_ENCONTRADA`; numa transação: `UPDATE "ChatConversa" SET atendimento_ref=NULL WHERE atendimento_ref=p_atendimento_ref AND id<>p_conversa_id AND conta_motorista_id=<conta>` (ticket transferido de Setor); se `p_ticket_criado` e o `atendimento_ref` anterior da conversa não é nulo e difere → insere `sistema/novo_atendimento` antes; grava `atendimento_ref`, `encerrada_em=NULL`; insere a mensagem do motorista; `ChatEnvio` → `confirmado`; `ultima_mensagem_id/em`; devolve `mensagem_id, novo_atendimento`. NÃO criar `hub_chat_atendimento_definir`.
- [ ] 2.4.5 `hub_chat_conversas()`, `hub_chat_mensagens(p_setor_id, p_desde, p_antes, p_limite)`, `hub_chat_marcar_lidas(p_setor_id, p_ate)`, `hub_chat_midia(p_mensagem_id)` conforme data-model (limite ≤ 100; `desde`/`antes` exclusivos → `VALIDACAO`; `hub_chat_midia` com `-- guarda:G-POSSE`); `hub_chat_conversas` devolve também `nao_lidas` por índice parcial.
- [ ] 2.4.6 `GRANT EXECUTE TO authenticated` só nas funções chamadas pelo PostgREST nesta tarefa; `REVOKE ALL FROM PUBLIC` em todas.

### 2.5 Webhook e push do canal chat `[C]`

Ref: data-model.md §Funções do webhook; research.md Decision 11; spec FR-019, FR-049

- [ ] 2.5.1 Recriar `hub_notificacao_enfileirar` lendo a definição viva (só existe em 0127:365-414): `DROP FUNCTION IF EXISTS hub_notificacao_enfileirar(int, text, int[], text[], text, text, text, text)` + `CREATE` com 9º arg `p_canal text DEFAULT 'caixa'`; `'caixa'` = comportamento atual byte a byte; `'chat'` não grava `NotificacaoMotorista` e preenche `"Aviso".link_push`; repetir `REVOKE ALL … FROM PUBLIC` e os GRANTs originais com a assinatura nova.
- [ ] 2.5.2 `hub_chat_evento_registrar(p_tipo, p_atendimento_ref, p_setor_id, p_chave_externa, p_cmv_mensagem_id, p_autor_nome, p_texto, p_midia_chave, p_midia_mime, p_midia_bytes, p_ocorrido_em)`: primeira linha exige `hub_jwt_cmv_webhook()`; sempre `UPDATE "CmvSyncControle" SET webhook_ultimo_em=now() WHERE id=1`; `ignorado` → só isso, devolve `ignorado`; resolve a conversa por `atendimento_ref = p_atendimento_ref`, senão (com `p_chave_externa ~ '^conta-motorista-[0-9]+$'` e `p_setor_id` não nulos) pela conversa `(conta da chave, setor)` gravando nela o `atendimento_ref`; nenhuma → `desconhecido`; `p_chave_externa` não nula e diferente de `'conta-motorista-'||conta_motorista_id` da conversa resolvida → `divergente`, nada gravado (`-- guarda:G-WEBHOOK-CONTATO`).
- [ ] 2.5.3 Tipo `mensagem`: `INSERT … ON CONFLICT (cmv_mensagem_id) DO NOTHING` (`-- guarda:G-IDEMP-WEBHOOK`); só se inseriu E `"ContaMotorista".ativo` (`-- guarda:G-ATIVO-PUSH`) chama `hub_notificacao_enfileirar(…, p_canal => 'chat')` com título fixo "Nova resposta no chat", corpo "Toque para ver a mensagem." (o banco não conhece o nome do setor, que vive no CMV — decisão registrada no plan §Adendo T15) e `link_push='/chat/'||setor_id`; devolve `{resultado:'gravada', aviso_id}` ou `{resultado:'repetida'}`.
- [ ] 2.5.4 Tipo `encerramento`: grava `encerrada_em` e mensagem `sistema/encerrado` com `autor_nome` só se `encerrada_em` ainda não estiver marcada para o mesmo `atendimento_ref`; devolve `encerrada` ou `repetida`.
- [ ] 2.5.5 `hub_chat_midia_uso()`: exige `hub_jwt_cmv_webhook()`; devolve `ChatMidiaUso.bytes` (bigint).
- [ ] 2.5.6 GRANT/REVOKE e `search_path` conforme cabeçalho do data-model.

### 2.6 Teste de banco da 0136 `[C]`

Ref: modelo `T/hub-campanhas-db.sh`

- [ ] 2.6.1 Criar `T/hub-chat-motorista-db.sh` (copiar estrutura de `T/hub-campanhas-db.sh`: sobe `hub-test-*`, aplica migrations por `infra/hub/scripts/migrate.sh`, roda SQL com claims simuladas por `set_config('request.jwt.claims', …)`), com `PASS/FAIL` por caso e exit ≠ 0 se algum falhar.
- [ ] 2.6.2 Casos de idempotência: aplicar a 0136 duas vezes sem erro; `SchemaMigration` registra uma vez.
- [ ] 2.6.3 Casos da fila: INSERT direto em `ContaMotorista` (simula caminho só-SQL) → 1 linha `pendente prioridade 1`; UPDATE de `nome` e gravação de CPF por `hub_entregador_documento_gravar` → volta a `pendente`; vínculo tardio em `Entregador.motorista_id` → `pendente`; carga inicial → contas sem linha entram com `prioridade 0` e não rebaixam as existentes; reivindicação devolve prioridade 1 antes de 0; segunda reivindicação concorrente com outro token → vazio; conta fora do grupo → `inelegivel`.
- [ ] 2.6.4 Casos de CPF: `hub_cmv_contato_reivindicar` com claim `motorista_cnpj` ou sem claim → 42501; `SELECT` direto em `ContaMotoristaCmv`/`EntregadorDocumento` como `authenticated` → negado; `hub_cmv_monitoracao()` não tem coluna de CPF.
- [ ] 2.6.5 Casos do app: envio para setor sem linha ou `habilitado=false` → `SETOR_INDISPONIVEL`; chave confirmada → `ja_enviada` com o mesmo `mensagem_id`; chave `enviando` recente → `em_andamento`; chave de outra conta → `CHAVE_INVALIDA`; `hub_chat_midia` de mensagem de outra conta → `CONVERSA_NAO_ENCONTRADA`; `ChatMidiaUso.bytes` soma e subtrai com insert/delete; `registrar_envio` com `p_ticket_criado=true` na primeira mensagem → `novo_atendimento=false` e nenhuma mensagem de sistema; com ref anterior diferente → 1 mensagem `novo_atendimento` antes da do motorista e `encerrada_em` nulo; o mesmo `p_atendimento_ref` já gravado em outra conversa da mesma conta → solto lá e gravado aqui, sem erro de `UNIQUE`.
- [ ] 2.6.6 Casos do webhook: mesmo `cmv_mensagem_id` 2× → 1 mensagem e 1 `Aviso`; conta `ativo=false` → mensagem gravada e 0 `Aviso`; `p_chave_externa` de outra conta → `divergente`, nada gravado; `chamadoId` desconhecido + `p_chave_externa`/`p_setor_id` da conta → resolve pela conversa e grava o `atendimento_ref`; sem chave → `desconhecido`; `ignorado` atualiza `webhook_ultimo_em`; chamadores antigos de `hub_notificacao_enfileirar` (8 args) continuam gravando `NotificacaoMotorista`.
- [ ] 2.6.7 Rodar o driver; anexar saída resumida em `EV/db.md`; commit `feat(hub): migration 0136 do chat do motorista` (0136 + driver + evidência).

---

## FASE 3 - Porta unica do CMV e simulador

### 3.1 `lib/cmv-client.js` (porta, erro unico, guardas) `[C]`

Ref: contracts/cmv-porta.md; spec FR-035, FR-037, FR-042

- [ ] 3.1.1 Criar `B/lib/cmv-client.js` exportando `criarPortaCmv({ env = process.env, transporteReal, simulador, log })`, a instância padrão `porta` (lazy) e `chaveExterna(contaId)` → `'conta-motorista-' + contaId` (único formatador da identidade — FR-051; o banco usa o mesmo literal em 2.5.2). Lê `CMV_CHAT_MODO`, `CMV_CHAT_BASE_URL`, `CMV_CHAT_TOKEN`, `CMV_CHAT_TIMEOUT_MS` (padrão 10000), `CMV_WEBHOOK_CHAVE_HMAC(_ANTERIOR)`, `CMV_CHAT_MIDIA_HOSTS` (padrão: host de `CMV_CHAT_BASE_URL`; no modo simulador, `cmv-simulador.invalid`), `CMV_WEBHOOK_MIDIA_TIMEOUT_MS` (padrão 4000), `NODE_ENV`.
- [ ] 3.1.2 Classe `CmvErro extends Error { tipo, codigo, mensagem }` e `sanearMensagem(texto)` (remove CPF `\d{3}\.?\d{3}\.?\d{3}-?\d{2}`, CNPJ `\d{2}\.?\d{3}\.?\d{3}/?\d{4}-?\d{2}`, e-mail; trunca 200). `classificarFalha({ status, motivo, timeout, semResposta })` → `negocio/CMV_RECUSOU` para 4xx com motivo (exceto 401/403 → `indisponivel/CREDENCIAL_RECUSADA` e 429 → `indisponivel/CMV_INDISPONIVEL`), `indisponivel/CMV_INDISPONIVEL` para timeout/5xx/sem resposta; flag `timeout` preservada no erro (`erro.timeout === true`) para o envio decidir `incerto`.
- [ ] 3.1.3 Guardas de boot: modo real com base URL sem `https://` → integração desligada (`// guarda:G-HTTPS`), toda operação lança `CmvErro indisponivel/CMV_INDISPONIVEL` e um log único `[cmv] integração desligada: base_url_sem_https`; `CMV_CHAT_MODO=simulador` com `NODE_ENV=production` → desligada (`// guarda:G-SIMULADOR-PROD`), log `[cmv] integração desligada: simulador_em_producao`. Modo real sem `transporteReal` (tarefa 10.1 pendente) → toda operação lança `indisponivel/CONTRATO_A_CONFIRMAR`.
- [ ] 3.1.4 Operações de transporte da porta (`listarSetores`, `salvarContato`, `entregarMensagem`, `entregarImagem`, `baixarMidia` — tabela de contracts/cmv-porta.md) delegando ao transporte ativo, com tempo limite por `AbortSignal.timeout(CMV_CHAT_TIMEOUT_MS)` e conversão de qualquer exceção em `CmvErro` (nunca propaga objeto do fetch); `log` só com `operacao/tipo/codigo/status`. `baixarMidia` confere na porta, antes do transporte: URL `https://` com host em `CMV_CHAT_MIDIA_HOSTS` (senão `{ naoImagem: true }` sem requisição).
- [ ] 3.1.5 `assinarCorpo(corpoBruto, chave)` → `'sha256=' + HMAC-SHA256 hex` e `autenticarWebhook(corpoBruto, cabecalhos)`: lê `cabecalhos['x-assinatura-conexao']`, compara com `assinarCorpo` da chave atual e da anterior por `crypto.timingSafeEqual` sobre buffers de mesmo tamanho (tamanho diferente compara contra buffer dummy, sem atalho) — linha marcada `// guarda:G-WEBHOOK-AUTH`; mesma função nos dois modos (o simulador assina com `assinarCorpo`). `chaveConfigurada()` → boolean.
- [ ] 3.1.5b `normalizarEvento(corpoBruto)` pura, exatamente o mapeamento de contracts/cmv-porta.md §EventoCmv: JSON inválido → `null`; `acao ∈ {from_internal, fila-data}` + `fromMe === true` + `mensagem.id` → `mensagem` (`texto = mensagem.body ?? msg.message`, truncado 4000; `midiaRef = mensagem.mediaUrl` só com `mensagem.mediaType`); `acao === 'closed'` → `encerramento`; o resto → `ignorado`; `autorNome = null`; copia só os campos do DTO (nunca `token_origin`, `connection_token`, `ticketData.whatsapp`).
- [ ] 3.1.6 `validarMidiaBaixada({ buffer, mimeDeclarado })`: aplica `detectarImagem(buffer, 5 MB)` de `lib/imagem.js`; não-imagem → `{ naoImagem: true }`. Usada pelo transporte em `baixarMidia`.
- [ ] 3.1.7 Criar `B/tests/hub-cmv-client-unit.test.js`: classificação (401→CREDENCIAL_RECUSADA indisponível; 429→indisponível; 422 com motivo→negocio com motivo saneado sem CPF/CNPJ/e-mail; 500/timeout→indisponível com `timeout` correto); guardas de boot (http://, simulador+production, real sem transporte); `autenticarWebhook` com chave atual/anterior/errada/cabeçalho ausente/tamanho diferente e corpo alterado em 1 byte; `normalizarEvento` sobre a fixture `B/tests/fixtures/cmv-aviso-from-internal.json` (o exemplo `from_internal` de `api/webhooks-da-conexao.md` com o token trocado por `TOKEN-FALSO`): `mensagem` com `atendimentoRef='15321'`, `setorId='5'`, `cmvMensagemId='1669479'`; mesma fixture com `fromMe:false` → `ignorado`; `closed` → `encerramento`; `start`/`open`/`action_from_user`/aviso só com `action` → `ignorado`; sem `mensagem.id` → `ignorado`; `JSON.stringify(evento)` não contém `TOKEN-FALSO`; `baixarMidia` com host fora da allowlist → sem chamada ao transporte; espião de `log` nunca recebe token, corpo ou nome; `chaveExterna(42) === 'conta-motorista-42'`. Registrar em `test` e `test:hub:unit`.

### 3.2 `lib/cmv-simulador.js` `[A]`

Ref: contracts/cmv-porta.md §Simulador; quickstart.md

- [ ] 3.2.1 Criar `B/lib/cmv-simulador.js` exportando `criarSimulador({ chaveHmac, arquivoControle = env.CMV_SIMULADOR_CONTROLE, arquivoEvidencia = env.CMV_SIMULADOR_EVIDENCIA })` com as operações de transporte em memória: `salvarContato` = upsert por `chaveExterna` (`contatoRef = 'sim-c-' + n`, o comportamento pedido no contrato §5); `entregarMensagem`/`entregarImagem`: ticket por `(chaveExterna, setorId)` reaproveitado enquanto aberto, novo com `ticketCriado:true` depois de `encerrar(atendimentoRef)` (helper de teste) ou na primeira vez; `cmvMensagemId = 'sim-' + contador`; deduplicação por `chaveIdempotencia` (mesma chave → mesmo resultado, sem nova mensagem).
- [ ] 3.2.2 Setores padrão (quando o controle não define): `sim-cadastro` "Cadastro" `#2563EB` seg–sex 08:00–18:00; `sim-financeiro` "Financeiro" `#16A34A` seg–sex 08:00–18:00 e sáb 08:00–12:00; `sim-operacional` "Operacional" `#EA580C` todos os dias 00:00–24:00 (24h); `sim-envio-xml` "Envio_XML" `#64748B` seg–sex 08:00–18:00; `sim-super` "Super Entregador" `#9333EA` seg–sex 09:00–17:00; `atendentes` 2,3,4,1,null.
- [ ] 3.2.3 Controle relido a cada chamada do arquivo JSON `CMV_SIMULADOR_CONTROLE` (ausente = sem falhas): `{ "setores": [...]?, "falhas": { "<operacao>": "indisponivel" | "negocio" | "timeout" | "credencial" } }`; `negocio` usa motivo "Contato bloqueado no simulador (CPF 123.456.789-00)" para provar o saneamento.
- [ ] 3.2.4 Sem formato próprio de evento: `gerarAviso({ tipo: 'mensagem'|'encerramento'|'eco', atendimentoRef, setorId, cmvMensagemId, texto, midiaRef, chaveExterna? })` devolve `{ corpo, cabecalhos }` no formato documentado (`acao: 'from_internal'` com `fromMe` true — `eco` = `fromMe:false` — ou `acao: 'closed'`; `chamadoId`, `queueId`, `eventoId` uuid, `sequencia` crescente, `enviadoEm`, `mensagem{id, body, mediaType, mediaUrl}`, `contato.externalId` só se informado) assinado por `assinarCorpo` de 3.1.5 no cabeçalho `x-assinatura-conexao`. `baixarMidia({midiaRef})` para `https://cmv-simulador.invalid/midia/<x>`: `sim-jpeg`/`sim-png` → fixture de imagem válida; `sim-pdf` → bytes de PDF; `sim-falha` → indisponível; `sim-lento` → espera além do timeout.
- [ ] 3.2.5 Evidência: cada operação anexa uma linha JSONL `{ ts, operacao, args }` com `nome` de contato mascarado (`CPF ***.***.***-NN`) e sem buffers; escrita síncrona `fs.appendFileSync` (só teste).
- [ ] 3.2.6 Criar `B/tests/hub-cmv-simulador-unit.test.js`: `salvarContato` 2× com a mesma chave → 1 contato; ticket reaproveitado e `ticketCriado:true` depois de `encerrar`; dedup por `chaveIdempotencia`; falha injetada por arquivo de controle temporário; evidência sem CPF em claro; `gerarAviso` passa em `autenticarWebhook` e em `normalizarEvento` da porta (mesmo código do modo real). Registrar em `test` e `test:hub:unit`.
- [ ] 3.2.7 Commit `feat(chat-motorista): porta do CMV e simulador`.

---

## FASE 4 - Setores, worker de canais e monitoracao

### 4.1 `lib/cmv-setores.js` (cache 60 s, single-flight, stale-if-error, horario) `[A]`

Ref: research.md Decisions 2, 3; spec FR-001, FR-006-FR-008, SC-007

- [ ] 4.1.1 Criar `B/lib/cmv-setores.js` com `criarCacheSetores({ porta, lerHabilitados, agora = Date.now, ttlMs = 60000, log })` e instância padrão. `obterSetores({ forcar=false, jwt })` → `{ setores: SetorCompleto[], obtidoEm, cmvDisponivel }`: uma `Promise` em voo compartilhada (single-flight); o snapshot junta `porta.listarSetores()` e `lerHabilitados(jwt)` (RPC `hub_chat_setor_app_listar` com o JWT do chamador; o dado não é por usuário). Falha do CMV com snapshot anterior → devolve o anterior com `cmvDisponivel=false`; sem anterior → lança `SETORES_INDISPONIVEIS`.
- [ ] 4.1.2 Falha ao ler `ChatSetorApp` → todos com `habilitado=false` (fail-closed, nunca "todos"). Setor com `id` fora de `^[A-Za-z0-9_-]{1,64}$` descartado com log `[cmv-setores] setor_descartado formato_id`; `cor` fora de `#RRGGBB` → `#64748B`.
- [ ] 4.1.3 `setoresHabilitados(snapshot)` = CMV ∩ `habilitado`; `invalidar()` zera o snapshot (chamada pelo PUT do hub; o CMV não tem aviso de alteração de Setor — research Decision 2).
- [ ] 4.1.4 Funções puras exportadas: `situacaoHorario(horario, agoraDate)` → `{ aberto, situacao }` com exatamente as regras de research.md Decision 3 ("Atende 24h" só com `00:00–24:00` nos 7 dias; aberto → "Atende até <fim>"; fechado → "Abre às <h>" hoje, "Abre amanhã às <h>", senão "Abre <dia> às <h>" com `dom. seg. ter. qua. qui. sex. sáb.`; sem faixa → "Sem horário definido") no fuso `America/Sao_Paulo` via `Intl.DateTimeFormat` (sem dependência); `horarioTexto(horario)` ("Seg. a sex. 8h–18h, sáb. 8h–12h", "Todos os dias, 24h"); minutos ≠ 0 escritos `8h30`.
- [ ] 4.1.5 Criar `B/tests/hub-cmv-setores-unit.test.js`: 1.000 chamadas simultâneas → 1 `listarSetores` (SC-007); TTL vence → nova consulta; erro com snapshot → stale + `cmvDisponivel=false`; erro sem snapshot → `SETORES_INDISPONIVEIS`; falha de `lerHabilitados` → zero habilitados; `situacaoHorario` em sexta 17:59/18:00, sábado 12:00 → "Abre seg. às 8h", domingo 23:00 → "Abre amanhã às 8h", segunda 07:00 → "Abre às 8h", virada de meia-noite em UTC vs SP, setor 24h, setor sem faixa; `horarioTexto` dos 5 setores do simulador. Registrar em `test` e `test:hub:unit`.

### 4.2 `lib/cmv-contato-sync.js` (worker unico e `garantirCanal`) `[C]`

Ref: research.md Decisions 4-8; spec FR-026-FR-034, FR-038/039, SC-005/006

- [ ] 4.2.1 Criar `B/lib/cmv-contato-sync.js` com `montarNomeContato(nome, cpf)` pura: `"<nome trim, espaços colapsados> — CPF 123.456.789-00"` (cpf 11 dígitos formatado) ou `"<nome> — CPF pendente"` (cpf nulo/inválido); devolve `{ nome, cpf, cpfPendente }` com `cpf` = os 11 dígitos ou `null` (vai em `cpfcnpj`, campo próprio — contracts/cmv-porta.md).
- [ ] 4.2.2 `sincronizarConta(linha, { porta })`: uma chamada `porta.salvarContato({ chaveExterna: chaveExterna(linha.conta_motorista_id), contatoRef: linha.contato_ref, nome, cpf })` (criação ou atualização decidida no transporte); devolve `{ situacao:'sincronizado', contatoRef, cpfPendente }` (`contatoRef` pode ser `null` — 2.3.5 preserva o anterior) ou, em `CmvErro`, `{ situacao:'falha', erroCodigo: erro.codigo }`. CPF só em variável local; nunca logado.
- [ ] 4.2.3 `executarCiclo({ rpc, porta, dormir, leaseToken })`: JWT via `generateHubPostgrestJWT({ cmvSyncWorker: true })` (único emissor); `hub_cmv_contato_reivindicar(lease, 50)`; para cada linha, `sincronizarConta` + `hub_cmv_contato_registrar`, com `await dormir(1000)` entre contas (1 conta/s); se o lote veio cheio (50), reivindica o próximo lote no mesmo ciclo (encadeia — SC-005 com prioridade); ao fim, `hub_chat_envio_expurgar()` e `avaliarAlertas` (tarefa 4.3). Exceção de uma conta não interrompe o lote.
- [ ] 4.2.4 `iniciarTick({ intervaloMs = 30000 })`: `setInterval` com flag de reentrada (ciclo em andamento → pula), `unref()`; `pararTick()` para testes. Log por ciclo só com contagens: `[cmv-sync] ciclo processadas=N falhas=M`.
- [ ] 4.2.5 `garantirCanal(contaId, { rpc, porta, agora, dormir })`: `hub_cmv_contato_reivindicar_conta`; `sincronizado` → `contatoRef`; reivindicada → `sincronizarConta` + registrar (mesma função do ciclo — FR-034); `ocupado` → repete a cada 500 ms por até 5 s; esgotado → `CmvErro indisponivel/CMV_INDISPONIVEL`; `inelegivel` → `CmvErro negocio/CMV_RECUSOU` com `mensagem` "Seu cadastro não está liberado para falar com as equipes pelo app.".
- [ ] 4.2.6 Criar `B/tests/hub-cmv-contato-sync-unit.test.js` com `rpc`/`porta` falsos: `montarNomeContato` (com/sem CPF, nome com espaços duplos, `cpf` em dígitos só sem pendência); dois ciclos da mesma conta com o simulador → 1 contato (SC-006) e o segundo com `contatoRef`; falha → `registrar` com `erroCodigo` do enum; 50 linhas → encadeia segundo lote; erro numa conta não para as outras; ritmo de 1 s entre contas (dormir espiado); `garantirCanal` ocupado→sincronizado dentro de 5 s e esgotado → indisponível; varredura: nenhuma chamada a `log` contém os 11 dígitos do CPF semeado. Registrar em `test` e `test:hub:unit`.

### 4.3 `lib/cmv-alerta.js` (monitoracao e alerta por e-mail) `[M]`

Ref: spec FR-047, FR-048; plan.md §Adendo (decisão 9)

- [ ] 4.3.1 Criar `B/lib/cmv-alerta.js` com `avaliarAlertas(monitoracao, { agora, tetoBytes })` pura → lista de motivos a disparar: `erro` se `com_erro > alerta_erro_qtd` e (`alerta_erro_em` nulo ou > 6 h); `webhook` se `ultima_msg_motorista_em` existe, é anterior a `agora − 2 h`, e (`webhook_ultimo_em` é nulo ou anterior a `ultima_msg_motorista_em`) e o carimbo `alerta_webhook_em` tem > 6 h; `midia` se `midia_uso_bytes ≥ 0,8 × teto` e carimbo > 6 h.
- [ ] 4.3.2 `dispararAlertas({ motivos, monitoracao, rpc, enviarEmail, destinatario, leaseToken, log })`: para cada motivo, monta assunto/texto fixos sem PII — `erro`: "[Chat do app] Contas com erro no canal do CMV" / "<N> contas estão com erro ao criar o canal no CMV. Veja em Chat do app no hub."; `webhook`: "[Chat do app] O CMV parou de avisar respostas" / "Há mensagem de motorista há mais de 2 h sem nenhum aviso do CMV desde <dd/mm hh:mm>. Confira o webhook da conexão do app no CMV."; `midia`: "[Chat do app] Armazenamento de fotos em <P>%" / "As fotos do chat ocupam <X> MB de <Y> MB. No teto, fotos novas são recusadas." — envia por `enviarEmail` de `B/lib/resend-email.js` se `CMV_ALERTA_EMAIL` existe (senão só log `[cmv-alerta] motivo=<m> sem_destinatario`), e chama `hub_cmv_alerta_registrar` mesmo sem destinatário.
- [ ] 4.3.3 Chamado só dentro de `executarCiclo` (instância com o lease de ciclo), após o lote; falha de e-mail não derruba o ciclo (`enviarEmail` nunca lança).
- [ ] 4.3.4 Criar `B/tests/hub-cmv-alerta-unit.test.js`: cada motivo dispara e respeita a janela de 6 h; `erro` não repete sem aumento; `webhook` não dispara com mensagem recente (< 2 h) nem com webhook posterior à mensagem; `midia` a 79 % não dispara e a 80 % dispara; texto do e-mail sem dígitos de CPF/CNPJ; sem destinatário → registra carimbo e não chama `enviarEmail`. Registrar em `test` e `test:hub:unit`.

### 4.4 Boot do worker no `server.js` `[A]`

- [ ] 4.4.1 Em `B/server.js`, logo após `adiantamentoWorker.iniciarTick()` (~linha 2918), `require('./lib/cmv-contato-sync').iniciarTick()` dentro de `try/catch` com log `[cmv-sync] tick não iniciado` (falha não derruba o boot).
- [ ] 4.4.2 Porta desligada (`porta.ativa === false`: modo real sem base URL/transporte, http, ou simulador em produção — propriedade exposta por `criarPortaCmv` da 3.1) → `executarCiclo` não reivindica nada e loga uma única vez `[cmv-sync] porta desligada; fila aguardando`, para a fila não queimar as 8 tentativas antes da tarefa 10.1.
- [ ] 4.4.3 Teste em `hub-cmv-contato-sync-unit`: porta desligada → zero chamadas a `hub_cmv_contato_reivindicar`. Commit `feat(chat-motorista): cache de setores, worker de canais e alertas`.

---

## FASE 5 - Rotas do backend

### 5.1 `lib/chat-dto.js` (validacao e DTOs) `[A]`

Ref: plan.md §Convenções de Borda; contracts/motorista-chat.md, hub-chat-app.md

- [ ] 5.1.1 Criar `B/lib/chat-dto.js` com: `REGEX_SETOR_ID`, `REGEX_CHAVE_UUID_V4`; `validarEnvio({ texto, temImagem, chave })` → `{ ok } | { erro: 'TEXTO_INVALIDO'|'CHAVE_INVALIDA' }` (texto `trim` 1..2000 obrigatório sem imagem; com imagem, texto opcional ≤ 2000); `validarCursor(query)` → `{ desde, antes, limite } | { erro:'VALIDACAO' }`; `validarAlteracoes(body, idsAtuais)` → 422 `VALIDACAO`/`SETOR_DESCONHECIDO`.
- [ ] 5.1.2 Mapeadores snake→camel explícitos: `mensagemDto(linha, setor)` (texto de sistema montado aqui: `novo_atendimento` → "Novo atendimento aberto com <setorNome>"; `encerrado` → "<autorNome> encerrou em dd/mm às hh:mm. Precisa de mais alguma coisa? É só escrever." com `autorNome` nulo (o aviso do CMV não traz o nome do atendente — contracts/cmv-porta.md §EventoCmv) usa o nome do setor; `imagemUrl` = `/api/motorista/chat/midia/<id>`), `conversaResumoDto(linha, setoresPorId)` (setor sumido → "Equipe indisponível", `podeEnviar=false`; prévia "Você: …"/"Foto" truncada 80), `setorAppDto`, `setorHubDto`, `canaisDto`.
- [ ] 5.1.3 `erroRpcParaHttp(erro)`: `SETOR_INDISPONIVEL`→403, `CHAVE_INVALIDA`→422, `CONVERSA_NAO_ENCONTRADA`→404 (mensagens vazias nas leituras), `PERMISSAO_NEGADA`→403, `VALIDACAO`→422, desconhecido/infra → 502 `INDISPONIVEL`.
- [ ] 5.1.4 Criar `B/tests/hub-chat-dto-unit.test.js`: limites 0/1/2000/2001 caracteres e só espaços; chave v4 válida e v1/maiúscula/curta inválidas; cursores exclusivos; DTOs sem campos `contatoRef`/`atendimentoRef`/`cnpj`; textos de sistema literais; "Equipe indisponível". Registrar em `test` e `test:hub:unit`.

### 5.2 `routes/motorista-chat.js` — leituras, lidas e midia `[C]`

Ref: contracts/motorista-chat.md; spec FR-010, FR-016-FR-022

- [ ] 5.2.1 Criar `B/routes/motorista-chat.js` (Router) com JWT de PostgREST pela claim do motorista no mesmo padrão de `B/routes/motorista-campanhas.js`; 4 limitadores `express-rate-limit` com `keyGenerator` por `req.motorista.cnpjPrestador` (padrão `motorista-campanhas.js:29-36`): leitura 120/min, envio 20/min (`LIMITE_MENSAGENS`), mídia 240/min (`// guarda:G-LIMITE-MIDIA`), todos respondendo `{erro}` no formato do app.
- [ ] 5.2.2 `GET /motorista/chat/setores` → `{ setores: SetorApp[], atualizadoEm }` (só habilitados); `SETORES_INDISPONIVEIS` → 503.
- [ ] 5.2.3 `GET /motorista/chat/conversas` → `{ conversas, setoresHabilitados }` (RPC `hub_chat_conversas` + snapshot de setores; com CMV fora usa o snapshot stale; sem snapshot algum, cada conversa sai com `setorNome="Equipe"`, `setorCor="#64748B"`, `podeEnviar=false` e `setoresHabilitados=0` — a resposta continua 200 para o histórico abrir).
- [ ] 5.2.4 `GET /motorista/chat/conversas/:setorId/mensagens` (regex → senão 404; `validarCursor`) → resposta do contrato incluindo `setorNome`, `setorCor`, `podeEnviar`; conversa inexistente → `{ mensagens: [] , … }`.
- [ ] 5.2.5 `POST /motorista/chat/conversas/:setorId/lidas` body `{ ate }` inteiro ≥ 0 → 204.
- [ ] 5.2.6 Criar `B/lib/chat-midia.js` (único dono do disco do chat): `DIR_CHAT = path.join(path.dirname(UPLOADS_DIR), 'chat')` (`UPLOADS_DIR` de `B/lib/hub-import-storage.js`); `caminhoMidia(chave)` = `path.resolve(DIR_CHAT, chave)` com conferência `startsWith(DIR_CHAT + path.sep)` (`// guarda:G-PATH`, lança se falhar); `gravarMidia({ pasta, buffer })` → grava `<DIR_CHAT>/<pasta>/<crypto.randomUUID()>` (diretório `0o700`, arquivo `0o600`) e devolve a `midia_chave`; `apagarMidia(chave)` silencioso; `lerMidia(chave)` → buffer ou `null`. Teste em `B/tests/hub-chat-midia-unit.test.js` (diretório temporário via `HUB_UPLOADS_DIR`: grava/lê/apaga; `../x` e caminho absoluto recusados). Registrar em `test` e `test:hub:unit`.
- [ ] 5.2.7 `GET /motorista/chat/midia/:mensagemId` (inteiro, senão 404): RPC `hub_chat_midia` → `lerMidia(midia_chave)`; ausente → 404 `MIDIA_NAO_ENCONTRADA`; resposta por `enviarFoto` de `lib/imagem.js`.

### 5.3 `POST /motorista/chat/conversas/:setorId/mensagens` (envio idempotente) `[C]`

Ref: contracts/motorista-chat.md §Ordem; spec FR-011-FR-015, FR-024, FR-034, FR-043, FR-044, FR-048; plan.md §Adendo T1-T5

- [ ] 5.3.1 `multer` `memoryStorage` com `limits { fileSize: 5 MB, files: 1, fields: 3 }`; erro `LIMIT_FILE_SIZE` → 413 `IMAGEM_GRANDE`; contador de envios com imagem em voo por processo (teto 5; excedente → 503 `CMV_INDISPONIVEL`).
- [ ] 5.3.2 Validação: `setorId` regex; `validarEnvio`; imagem por `detectarImagem(buffer, 5 MB)` ignorando o `Content-Type` declarado (`// guarda:G-MAGIC`) → 422 `IMAGEM_INVALIDA`.
- [ ] 5.3.3 Mapa em memória `confirmacoesPendentes` (`Map` com teto 1.000 entradas e validade 10 min, expurgo na inserção; comentário `ponytail:` do plan T5) guardando `{ conversaId, atendimentoRef, ticketCriado, cmvMensagemId, texto, midia }`: chave presente → pula direto para 5.3.8.
- [ ] 5.3.4 Setor ∈ `setoresHabilitados(snapshot)` (`// guarda:G-SETOR-CACHE`) → senão 403 `SETOR_INDISPONIVEL` sem nenhuma RPC nem chamada ao CMV; depois `hub_chat_envio_iniciar(setorId, chave)`: `ja_enviada` → 201 com a mensagem existente (`novoAtendimento:false`); `em_andamento` → 409 `ENVIO_EM_ANDAMENTO`.
- [ ] 5.3.5 Com imagem: `midia_uso_bytes + buffer.length > CMV_CHAT_MIDIA_TETO_BYTES` (padrão 2147483648) → `hub_chat_envio_encerrar(descartar)` e 503 `ARMAZENAMENTO_CHEIO`; senão `gravarMidia({ pasta: String(conversa_id), buffer })` de `lib/chat-midia.js`.
- [ ] 5.3.6 Orçamento de 25 s (`const prazo = Date.now() + 25000`): antes de cada chamada externa, se `Date.now() > prazo` → falha indisponível sem enviar. `garantirCanal(conta_motorista_id)` (o contato existe com nome e CPF antes da primeira entrega). Não há abertura de atendimento: o CMV escolhe ou abre o ticket na entrega (contrato §1).
- [ ] 5.3.7 `porta.entregarMensagem`/`entregarImagem` com `{ chaveExterna: chaveExterna(conta_motorista_id), setorId, chaveIdempotencia: chave, … }` → `{ atendimentoRef, cmvMensagemId, ticketCriado }`. `CmvErro`: `negocio` → encerrar `descartar`, apagar arquivo, 422 `CMV_RECUSOU` com `motivo`; `indisponivel` com `timeout` → encerrar `incerto`; sem timeout → `descartar`; apagar arquivo; 503 `CMV_INDISPONIVEL`.
- [ ] 5.3.8 `hub_chat_mensagem_registrar_envio` (com `atendimentoRef`/`ticketCriado` da entrega) com até 2 novas tentativas (250 ms, 1.000 ms); sucesso → 201 `{ mensagem, novoAtendimento }` (`novoAtendimento` = `novo_atendimento` devolvido pela RPC); falha das 3 → guarda a entrada de 5.3.3 em `confirmacoesPendentes[chave]`, log `[motorista-chat] gravacao_pendente conversa=<id>` e 503 `GRAVACAO_PENDENTE`.
- [ ] 5.3.9 Criar `B/tests/motorista-chat-rotas-unit.test.js` (supertest-like com `express` e dependências injetadas; registrar em `test` e em `HUB_SEM_PREFIXO` + `test:hub:unit`): setor forjado → 403 e 0 chamadas à porta (SC-004); setor desligado só no banco (cache ainda habilitado) → 403 pela RPC; texto 0/2001 → 422; PDF renomeado `.jpg` → 422; 5 MB+1 → 413; 21º envio no minuto → 429; CMV indisponível → 503 e `registrar` nunca chamado (FR-024) e arquivo apagado; timeout → `encerrar('incerto')`; `entregarMensagem` recebe `chaveExterna='conta-motorista-<id>'` e a `chave` do rascunho; `novoAtendimento` da resposta vem da RPC; chave `ja_enviada` → 201 sem chamar a porta; `em_andamento` → 409; registrar falha 3× → 503 `GRAVACAO_PENDENTE`, e o reenvio com a mesma chave chama `registrar` sem chamar a porta; teto de mídia → 503 `ARMAZENAMENTO_CHEIO`; mídia de outra conta → 404; `midia_chave` com `../` (stub de RPC adulterado) → 404 sem ler disco; 241ª leitura de mídia no minuto → 429; orçamento estourado → 503 sem `entregarMensagem`.

### 5.4 `routes/cmv-webhook.js` `[C]`

Ref: contracts/cmv-porta.md §Rota webhook; spec FR-018-FR-020, FR-041, FR-049, FR-050

- [ ] 5.4.1 Criar `B/routes/cmv-webhook.js`: `express.raw({ type: '*/*', limit: '256kb' })` só nela; limitador 600/min por IP; `chaveConfigurada()` falso → 503 corpo vazio; `autenticarWebhook(req.body, req.headers)` falso → 401 corpo vazio e log `[cmv-webhook] auth_falhou ip=<ip>` (contagem, nunca o valor recebido). O corpo nunca vai a log (carrega o Token da Conexão).
- [ ] 5.4.2 `normalizarEvento` nulo → 400 vazio; `mensagem` com `midiaRef`: `porta.baixarMidia` com `CMV_WEBHOOK_MIDIA_TIMEOUT_MS`; falha → 503 sem gravar; host fora da allowlist ou não-imagem → grava só o texto "A equipe enviou um anexo que o app ainda não abre."; teto de mídia atingido → texto "A equipe enviou uma foto que não pôde ser guardada."; imagem válida → `gravarMidia({ pasta: '0', buffer })` de `lib/chat-midia.js` (pasta `0` reservada à mídia da equipe: a conversa só é conhecida dentro da RPC, `0` nunca é id de conversa e casa o CHECK `^[0-9]+/…`; a posse na leitura é conferida pela mensagem, não pela pasta). O teto do FR-048 é conferido antes de baixar por `hub_chat_midia_uso()` (tarefa 2.5.5).
- [ ] 5.4.3 JWT `generateHubPostgrestJWT({ cmvWebhook: true })` (único emissor) e `hub_chat_evento_registrar` com `atendimentoRef`, `setorId`, `chaveExterna` do evento; `gravada` → 200 e `processarAviso(avisoId)` de `lib/hub-push-worker.js` em fire-and-forget (`.catch(log)`); `repetida`/`encerrada`/`ignorado`/`desconhecido`/`divergente` → 200 `{"ok":true}` com log `[cmv-webhook] evento descartado: <motivo>` quando não gravado; erro do banco → 503 vazio (apagar a mídia gravada).
- [ ] 5.4.4 Criar `B/tests/hub-cmv-webhook-unit.test.js` com avisos de `simulador.gerarAviso`: sem chave configurada → 503; assinatura errada/ausente/corpo adulterado → 401 vazio; chave anterior → 200; JSON malformado (assinado) → 400; mesma mensagem 2× com `eventoId` diferente → 1 `processarAviso`; `eco` (`fromMe:false`) → nada gravado; mídia `sim-lento` → 503 e nada gravado; `sim-pdf` → texto de anexo; erro do banco → 503; espião de log nunca recebe o valor de `token_origin` posto no corpo. Registrar em `test` e `test:hub:unit`.

### 5.5 `routes/hub-chat-app.js` (tela Chat do app no hub) `[A]`

Ref: contracts/hub-chat-app.md; spec FR-002-FR-005, FR-033, FR-047

- [ ] 5.5.1 Criar `B/routes/hub-chat-app.js` usando `criarRota({ modulo: 'chat_app', limiteEscrita: 60 por 15 min por usuário, exigirGrupoMovee: true })` de `lib/hub-rota.js`, permissão `chat_app.configurar` em todas as rotas (leitura e escrita).
- [ ] 5.5.2 `GET /setores` e `POST /setores/atualizar` (`forcar:true`, rate limit de escrita) → `{ setores: SetorHub[], atualizadoEm, cmvDisponivel }` com `novo` = sem linha em `ChatSetorApp`.
- [ ] 5.5.3 `PUT /setores`: `validarAlteracoes` contra os ids do snapshot; `hub_chat_setor_app_salvar`; `registrarAuditoria({ acao:'chat_app.setores_salvos', recurso:'ChatSetorApp', detalhes:{ alteracoes:[{setorId, antes, depois}] } })` só se houve mudança; `cacheSetores.invalidar()`; resposta `{ alteradas, habilitados }`.
- [ ] 5.5.4 `GET /canais` → `canaisDto(hub_cmv_monitoracao())` com `midiaTetoBytes` do env.
- [ ] 5.5.5 Criar `B/tests/hub-chat-app-rotas-unit.test.js`: sem permissão → 403 em GET e PUT (FR-004); fora do grupo → 403 `FORA_DO_GRUPO_MOVEE`; `setorId` desconhecido → 422; auditoria com só os itens alterados e `antes=null` para novo; PUT invalida o cache; `/canais` sem campos de pessoa. Registrar em `test` e `test:hub:unit`.

### 5.6 Push com deep link e avisos do hub `[A]`

Ref: plan.md §Mudança aditiva no push; research.md Decision 11

- [ ] 5.6.1 `B/lib/hub-push-worker.js` → `obterAvisoResumo` lê `link_push`; payload `{ avisoId, titulo, corpo, url? }` só com `url` quando houver; teste de tamanho ≤ 1024 bytes mantido.
- [ ] 5.6.2 `B/routes/hub-avisos.js` (~linha 238): listagem exclui `categoria = chat`.
- [ ] 5.6.3 Atualizar `B/tests/hub-push-worker-unit.test.js` (payload com/sem `url`) e `B/tests/hub-avisos-rotas-unit.test.js` (filtro de categoria). Aceite: suítes passam.

### 5.7 Montagem, configuracao e documentacao do backend `[A]`

- [ ] 5.7.1 `B/server.js`: montar `cmv-webhook` em `/integracoes/cmv/webhook` **antes** de `app.use(express.json())` (linha ~233); `motoristaRoutes.router.use('/', motoristaRoutes.authenticateMotorista, motoristaChatRoutes.router)` junto do de campanhas (~2774); `app.use('/api/v1/hub/chat-app', hubChatAppRoutes.router)` junto de campanhas (~2848).
- [ ] 5.7.2 `infra/hub/.env.hub.*.example`: `CMV_CHAT_MODO`, `CMV_CHAT_BASE_URL`, `CMV_CHAT_TOKEN`, `CMV_CHAT_TIMEOUT_MS`, `CMV_WEBHOOK_CHAVE_HMAC`, `CMV_WEBHOOK_CHAVE_HMAC_ANTERIOR`, `CMV_CHAT_MIDIA_HOSTS`, `CMV_WEBHOOK_MIDIA_TIMEOUT_MS`, `CMV_CHAT_MIDIA_TETO_BYTES`, `CMV_ALERTA_EMAIL` sem valor, com comentário de uma linha cada (`CMV_CHAT_TOKEN` = Token da Conexão "App Motorista"; `CMV_WEBHOOK_CHAVE_HMAC` = Token da Empresa até o CMV entregar o segredo dedicado).
- [ ] 5.7.3 `infra/hub/compose.hub.test.yml` (backend): `CMV_CHAT_MODO=simulador`, `CMV_SIMULADOR_EVIDENCIA=/data/cmv.jsonl`, `CMV_SIMULADOR_CONTROLE=/data/cmv-controle.json`, `CMV_WEBHOOK_CHAVE_HMAC=${CMV_WEBHOOK_CHAVE_HMAC_TESTE:-chave-hmac-de-teste-do-chat-motorista-32b}`, `CMV_CHAT_MIDIA_TETO_BYTES=${CMV_CHAT_MIDIA_TETO_BYTES_TESTE:-2147483648}`, e acrescentar o volume anônimo `- /data` à lista `volumes:` do serviço `backend` (hoje ele só monta `./mocks/push-mock/tls`; os mocks já usam `- /data` pelo mesmo motivo — o `appendFileSync` da evidência precisa de diretório gravável, comentário em `compose.hub.test.yml:72-74`).
- [ ] 5.7.4 `B/README.md`: seção das rotas novas (app, hub, webhook) com auth e códigos de erro (Constitution III).
- [ ] 5.7.5 Rodar `B: npm test` (com verificador de órfãos) e commit `feat(chat-motorista): rotas do app, do hub e webhook`. Aceite: 0 falhas, verificador exit 0.

---

## FASE 6 - App motorista

Ref: contracts/motorista-chat.md; spec US1, FR-021-FR-025, FR-045, FR-046; protótipo aprovado (PLANO.md)

### 6.1 `lib/chat-api.ts` (cliente, tipos e mapa de erros) `[A]`

- [ ] 6.1.1 Criar `M/lib/chat-api.ts` usando o cliente existente (`M/lib/api-client.ts`): tipos `SetorApp`, `ConversaResumo`, `Mensagem`, `RespostaMensagens`, `RespostaConversas` (com `setoresHabilitados`) exatamente como o contrato; funções `listarSetores`, `listarConversas`, `listarMensagens(setorId, { desde?, antes?, limite? })`, `marcarLidas(setorId, ate)`, `enviarMensagem(setorId, { chave, texto?, imagem?: Blob })` (multipart, timeout 30 s).
- [ ] 6.1.2 `mensagemErroChat(erro: unknown): string` — único dono do mapa código→texto (tabela do contrato, inclusive `ENVIO_EM_ANDAMENTO`, `GRAVACAO_PENDENTE`, `ARMAZENAMENTO_CHEIO`, `CHAVE_INVALIDA`); `CMV_RECUSOU` usa `motivo` se não vazio; rede/desconhecido → "Não foi possível enviar agora. Tente de novo."; `limpaRascunho(erro): boolean` = true só para `GRAVACAO_PENDENTE`.
- [ ] 6.1.3 Criar `M/lib/chat-api.test.ts`: cada código → texto literal; `CMV_RECUSOU` com/sem motivo; `limpaRascunho`; parse das fixtures `M/lib/__fixtures__/chat-{setores,conversas,mensagens}.json` (geradas em 8.2) sem campo extra. Registrar no `scripts.test` de `M/package.json`.

### 6.2 `lib/imagem-compressao.ts` (decisao 6) `[A]`

Ref: spec FR-013; plan.md §Adendo (Fotos)

- [ ] 6.2.1 Criar `M/lib/imagem-compressao.ts` com `calcularDimensoes(largura, altura, max = 1600)` pura (mantém proporção, nunca amplia) e `comprimirFoto(arquivo: Blob, deps = { criarBitmap: createImageBitmap, criarCanvas })`: `createImageBitmap(arquivo, { imageOrientation: 'from-image' })`, desenha em canvas com fundo branco, `toBlob('image/jpeg', q)` com q = 0,82 e descendo 0,08 até ≤ 300.000 bytes ou q = 0,5; devolve o menor `Blob` obtido. Re-codificar descarta EXIF.
- [ ] 6.2.2 Falha de decodificação (formato que o navegador não abre) → lança `Error('IMAGEM_INVALIDA')`, mapeado por `mensagemErroChat` para o texto de foto inválida.
- [ ] 6.2.3 Criar `M/lib/imagem-compressao.test.ts` com encoder falso: `calcularDimensoes` (4000×3000 → 1600×1200; 800×600 inalterado; retrato); loop de qualidade para no primeiro ≤ 300 KB e no piso 0,5; erro de decodificação. Registrar no `scripts.test`.

### 6.3 `lib/chat-polling.ts` (busca incremental) `[A]`

Ref: spec FR-021; SC-002

- [ ] 6.3.1 Criar `M/lib/chat-polling.ts` com `criarPolling({ buscar(desde), aoReceber, intervaloMs = 10000, doc = document, setTimeoutFn, clearTimeoutFn })` → `{ iniciar(ultimoId), parar() }`: agenda com `setTimeout` encadeado (nunca sobrepõe requisições), para quando `doc.visibilityState === 'hidden'` e retoma imediatamente ao voltar `visible`; erro de rede mantém o cursor e tenta no próximo ciclo.
- [ ] 6.3.2 Criar `M/lib/chat-polling.test.ts` com relógio e documento falsos: intervalo de 10 s; cursor avança para o maior `id`; aba oculta não chama `buscar`; voltar visível busca na hora; requisição lenta não dispara outra em paralelo. Registrar no `scripts.test`.

### 6.4 Pagina `/chat` (lista de conversas e escolha da equipe) `[A]`

Ref: plan.md §Adendo T10, §Onde a informação já aparece

- [ ] 6.4.1 Criar `M/app/(app)/chat/page.tsx`: carrega `listarConversas` e `listarSetores` em paralelo; seção "Suas conversas" (bolinha de cor + **nome em texto**, prévia, hora, contador de não lidas com `aria-label="<n> mensagens não lidas"`, rótulo "Encerrado") e seção "Falar com uma equipe" (nome, situação de horário do servidor); toque → `/chat/<setorId>`.
- [ ] 6.4.2 Estados: carregando = `Skeleton` de `M/components/ui/skeleton.tsx` com `aria-busy="true"`; vazio = "Você ainda não conversou com nenhuma equipe. Escolha uma abaixo para começar."; erro = "Não foi possível carregar suas conversas." + botão "Tentar de novo"; `SETORES_INDISPONIVEIS` = texto do contrato na seção de equipes. Atualiza ao montar e em `visibilitychange` → `visible` (sem intervalo).
- [ ] 6.4.3 Acessibilidade (FR-046): itens são `Link` com área ≥ 44×44 px, foco visível do design system, contraste do tema existente; nenhuma informação só por cor.

### 6.5 Pagina `/chat/[setorId]` (conversa) `[A]`

Ref: spec US1, FR-021-FR-025, FR-043-FR-045; plan.md §Adendo T3, T11, T14

- [ ] 6.5.1 Criar `M/app/(app)/chat/[setorId]/page.tsx`: cabeçalho com `setorNome` e situação; lista com `role="log"` e `aria-live="polite"`; histórico pela primeira chamada sem cursor e "Carregar anteriores" com `antes=<menor id>`; polling por `criarPolling`; ao exibir mensagens da equipe, `marcarLidas(setorId, maiorId)`.
- [ ] 6.5.2 Mensagens renderizadas como texto puro (sem `dangerouslySetInnerHTML`, sem autolink em HTML); imagem por `<img src={imagemUrl} alt="Foto enviada por <autor>">`; mensagem de sistema com estilo próprio; encerrado mostra o texto montado pelo servidor e o campo continua habilitado (FR-023).
- [ ] 6.5.3 Campo de escrita: `textarea` com `maxLength=2000` e contador, botão "Anexar foto" (`aria-label`, `input type=file accept="image/jpeg,image/png,image/webp"`, compressão por `comprimirFoto` antes de anexar, prévia removível) e botão "Enviar mensagem" (`aria-label`; desabilitado com texto vazio sem foto ou > 2000).
- [ ] 6.5.4 Rascunho com `chave = crypto.randomUUID()` criada ao começar o rascunho e mantida em falha; estado "Enviando…" (anunciado por `aria-live`); sucesso ou `GRAVACAO_PENDENTE` → limpa o campo e gera chave nova; demais erros → mantém texto, foto e chave e mostra `mensagemErroChat(erro)` (FR-024).
- [ ] 6.5.5 `podeEnviar=false` → o campo é trocado pelo aviso "Essa equipe não atende mais pelo app." (histórico visível; vale para abertura direta pelo push — FR-045); setor fechado → aviso de fora de horário do FR-025 acima do campo, envio permitido.
- [ ] 6.5.6 Estados de carregamento/erro da conversa iguais aos da 6.4.2 ("Não foi possível carregar a conversa." + "Tentar de novo").

### 6.6 Ponto de entrada na home, push e link permitido `[A]`

Ref: spec FR-009; plan.md §Onde a informação já aparece; research.md Decision 11

- [ ] 6.6.1 Criar `M/components/card-chat.tsx` ("Fale com a Movee") e inseri-lo em `M/app/(app)/movimento/page.tsx` logo após `<NotificacoesCard />`: uma chamada `listarConversas`; `setoresHabilitados === 0` ou erro → não renderiza (fail-silent como `NotificacoesCard`); soma de `naoLidas` > 0 → selo com `aria-label="<n> mensagens não lidas"`. NÃO alterar `M/components/bottom-nav.tsx`.
- [ ] 6.6.2 `M/lib/notificacao-link.ts`: acrescentar `/^\/chat\/[A-Za-z0-9_-]{1,64}$/` a `PERMITIDOS`; `M/lib/notificacao-link.test.ts`: `/chat/sim-financeiro` aceito, `/chat/../x` e `/chat/` recusados.
- [ ] 6.6.3 `M/app/sw.ts` → `parsePayloadAviso` aceita `url?: string`; clique usa `linkPermitido(url) ?? '/avisos/<id>'`; `M/app/sw.test.ts`: payload com `url` válida abre a URL, inválida e ausente caem em `/avisos/<id>`.
- [ ] 6.6.4 Rodar em `M`: `npm test`, `npx tsc --noEmit`, `npm run lint` (comparar com `EV/baseline.md`) e commit `feat(app-motorista): chat com as equipes`.

---

## FASE 7 - Hub: tela Chat do app no hub

Ref: contracts/hub-chat-app.md; spec US2, FR-003-FR-005, FR-033, FR-046, FR-047

### 7.1 `lib/hub/chat-app-api.ts` `[A]`

- [ ] 7.1.1 Criar `V/lib/hub/chat-app-api.ts` no padrão de `V/lib/hub/campanhas-api.ts` (`criarRequest(falha)` + mapa de mensagens): `listarSetores`, `atualizarSetores` (POST forçar), `salvarSetores(alteracoes)`, `obterCanais`; tipos `SetorHub`, `RespostaSetoresHub`, `Canais` do contrato; mensagens para `PERMISSAO_NEGADA`, `MODULO_DESABILITADO`, `FORA_DO_GRUPO_MOVEE`, `SETOR_DESCONHECIDO`, `SETORES_INDISPONIVEIS`, `LIMITE_EXCEDIDO`.
- [ ] 7.1.2 Criar `V/lib/hub/chat-app-api.test.ts` (vitest): cada código → mensagem; parse da fixture `V/lib/hub/__fixtures__/chat-app-setores.json` e `chat-app-canais.json` (geradas em 8.2).

### 7.2 Pagina `app/hub/dashboard/chat_app/page.tsx` `[A]`

- [ ] 7.2.1 Antes de codar, registrar no topo do arquivo (comentário de 3 linhas) a conferência do plan §Onde a informação já aparece (hub Avisos não mostra chat; contagens só aqui).
- [ ] 7.2.2 Seção "Equipes": por setor, `Switch` do Base UI rotulado pelo nome do setor, bolinha de cor + nome em texto, `horarioTexto`, situação, atendentes (ou "—"), selo "Novo" (texto); resumo "<N> de <M> aparecem no app"; "Atualizado há <X>" + botão "Atualizar"; `cmvDisponivel=false` → aviso "O CMV não respondeu; mostrando a última lista de <hh:mm>.".
- [ ] 7.2.3 Edição em rascunho: botões "Salvar <N> alterações" e "Descartar"; ao salvar com 0 habilitados, aviso da spec US2 cenário 5 antes de confirmar; sucesso recarrega a lista; erros por mensagem do cliente.
- [ ] 7.2.4 Seção "Canal de cada motorista": 4 contagens (com canal, na fila, com erro, CPF pendente), frase literal do FR-033, "Pedido mais antigo na fila: há <X>", "Último aviso do CMV: há <X>" (ou "nenhum ainda"), "Fotos: <X> MB de <Y> MB".
- [ ] 7.2.5 Estados de carregando/erro no padrão das telas do hub existentes; WCAG 2.1 AA (rótulos, contraste, foco, alvo ≥ 44 px nos switches).
- [ ] 7.2.6 Criar `V/app/hub/dashboard/chat_app/page.test.tsx` (vitest + jsdom): selo Novo, contagem "N de M", Salvar/Descartar, aviso de zero habilitados, `cmvDisponivel=false`, contagens sem dado pessoal.

### 7.3 Navegacao do modulo `[M]`

- [ ] 7.3.1 `V/lib/hub/module-nav.ts`: ícone e descrição de `chat_app` ("Chat do app" / "Equipes que aparecem no app do motorista e canais no CMV"); `V/lib/hub/module-nav.test.ts` atualizado.
- [ ] 7.3.2 Rodar em `V`: `npm test`, `npx tsc --noEmit`, `npm run lint` (vs baseline), `npm run build` (após conferir disco/swap). Commit `feat(hub): tela Chat do app no hub`.

---

## FASE 8 - Integracao, roundtrip e E2E

Ref: quickstart.md cenários 1-10; CLAUDE.md §Comandos (drivers; Playwright só em container)

### 8.1 Driver de integracao `T/hub-chat-motorista-integration.sh` `[C]`

- [ ] 8.1.1 Criar o driver copiando a estrutura de `T/hub-push-avisos-integration.sh` (preflight, `hub-test-*` efêmero, migrate, backend com `compose.hub.test.yml`, limpeza no `trap`), com helpers `controle_cmv '<json>'` (grava `/data/cmv-controle.json` via `docker exec`) e `webhook '<json>'` (POST na rota real com o corpo no formato documentado e `x-assinatura-conexao: sha256=$(printf '%s' "$corpo" | openssl dgst -sha256 -hmac "$CHAVE" | cut -d' ' -f2)`).
- [ ] 8.1.2 Cenários 1-4 e 7 do quickstart via HTTP real (app com cookie de motorista de teste do grupo Movee; hub com usuário com/sem `chat_app.configurar`), conferindo banco (`psql`) e `/data/cmv.jsonl`.
- [ ] 8.1.3 Cenário 5 (gatilhos + duas instâncias): além do backend, rodar em paralelo `docker exec <backend> node -e "require('./lib/cmv-contato-sync').executarCiclo()"` duas vezes simultâneas; aceite = exatamente 1 `salvarContato` de criação por conta no JSONL e nomes com "CPF pendente"/CPF formatado.
- [ ] 8.1.4 Cenário 6 (8 falhas → `erro`, demais contas seguem) acelerando o backoff por `UPDATE … SET proxima_tentativa_em = now()` entre ciclos (só no banco de teste).
- [ ] 8.1.5 Cenários novos: chave repetida após confirmação → mesmo `id` e 1 `entregarMensagem` no JSONL (FR-043); setor desligado no hub numa instância e envio por outra (segundo container ou `node -e` chamando a rota) → 403 imediato (T1); conta `ativo=false` recebe webhook → mensagem gravada, 0 `Aviso` (FR-049); aviso `fromMe:false` (eco) → nada gravado; aviso com assinatura errada → 401 e nada gravado; teto de mídia baixo (`CMV_CHAT_MIDIA_TETO_BYTES_TESTE=1000`) → 503 `ARMAZENAMENTO_CHEIO`.
- [ ] 8.1.6 Cenário 8 (varredura de CPF, SC-008): coletar `docker logs` do backend, todas as respostas HTTP salvas pelo driver e `SELECT detalhes FROM "Auditoria"`; `grep -E` pelos CPFs semeados (com e sem máscara) → 0 ocorrências; o JSONL só com CPF mascarado.
- [ ] 8.1.7 Saída `PASS/FAIL` por cenário, exit ≠ 0 em qualquer falha; resumo em `EV/integracao.md` com números.

### 8.2 Roundtrip backend-frontend (cenario 9) `[A]`

- [ ] 8.2.1 No driver 8.1, capturar as respostas reais de `GET /api/motorista/chat/setores`, `/conversas`, `…/mensagens` e `GET /api/v1/hub/chat-app/setores`, `/canais` e gravar em `EV/payloads/*.json` (sem cookie/cabeçalho).
- [ ] 8.2.2 Copiar os payloads para `M/lib/__fixtures__/chat-*.json` e `V/lib/hub/__fixtures__/chat-app-*.json`; os testes 6.1.3 e 7.1.2 passam a parsear essas fixtures reais.
- [ ] 8.2.3 Conferência automática no driver: `jq` lista as chaves de cada objeto e compara com o contrato; qualquer chave fora (`contatoRef`, `atendimentoRef`, `cnpj`, `cpf`) → FAIL.

### 8.3 E2E de navegador `T/hub-chat-motorista-e2e-browser.sh` `[A]`

- [ ] 8.3.1 Criar `V/playwright.config.hub-chat-motorista.ts` (`testDir: './tests/e2e-hub-chat-motorista'`, modelo `playwright.config.motorista-push.ts`) e o driver no modelo de `T/hub-motorista-push-e2e-browser.sh` + `T/hub-campanhas-e2e-browser.sh` (Playwright no container oficial; nunca no host).
- [ ] 8.3.2 Spec do hub: ligar "Financeiro" (selo Novo some após salvar), aviso ao desligar todos, contagens de canais visíveis, usuário sem permissão não vê o menu.
- [ ] 8.3.3 Spec do app: card "Fale com a Movee" só com setor ligado; 3 toques até enviar (SC-001); mensagem enviada aparece; resposta injetada no webhook aparece em ≤ 15 s com a aba visível; CMV indisponível mantém o texto no campo; setor desligado mostra o aviso no lugar do campo; foto PNG grande é comprimida (o `Content-Length` do multipart enviado < 400 KB) e exibida.
- [ ] 8.3.4 Acessibilidade no E2E: `getByRole('log')` presente; botões por `getByRole('button', { name: 'Enviar mensagem' })` e `'Anexar foto'`; caixa de cada alvo tocável ≥ 44×44 (medida pelo `boundingBox`).
- [ ] 8.3.5 Rodar o driver; anexar resultado em `EV/e2e.md`; reverter `package-lock.json` se o container o reescreveu; commit `test(chat-motorista): integração e E2E`.

---

## FASE 9 - Gates, controle negativo e revisao adversarial

### 9.1 Gates com numeros `[C]`

Ref: CLAUDE.md §Rito do ciclo git etapa 1

- [ ] 9.1.1 `B`: `npm test` (inclui `node scripts/checar-testes-orfaos.js` como pretest, exit 0) e `npm run test:hub:unit`; `M`: `npm test`, `npx tsc --noEmit`, `npm run lint`; `V`: `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build` (disco ≥ 20 GB e swap conferidos antes).
- [ ] 9.1.2 Lint comparado com `EV/baseline.md`: erro novo bloqueia (corrigir); erro pré-existente não. Detector impeccable sobre `M/app/(app)/chat/**`, `M/components/card-chat.tsx` e `V/app/hub/dashboard/chat_app/**`: 0 achados.
- [ ] 9.1.3 Drivers `T/hub-chat-motorista-db.sh`, `T/hub-chat-motorista-integration.sh`, `T/hub-chat-motorista-e2e-browser.sh` verdes, e os drivers já existentes de push/avisos (`T/hub-push-avisos-integration.sh`, `T/hub-push-worker-integration.sh`) sem regressão (a 0136 mexe em `hub_notificacao_enfileirar`).
- [ ] 9.1.4 Registrar todos os números em `EV/gates.md` (testes, falhas, lint antes/depois, tsc, build, drivers).

### 9.2 Controle negativo com guarda anti-oco `[C]`

Ref: CLAUDE.md §O que escapa de gate verde (guarda anti-oco); memória "controle negativo pega teste oco"

- [ ] 9.2.1 Criar `T/hub-chat-motorista-controle-negativo.sh`: para cada ID de guarda (lista das Regras, item 5) — (a) `grep -n "guarda:<ID>"` no arquivo alvo, **abortar se não achar exatamente as linhas esperadas**; (b) neutralizar a linha (JS: trocar a condição por `false`/remover a chamada; SQL: comentar a linha e reaplicar a função no banco de teste) por `sed` no arquivo, depois de copiar o original para um diretório de `mktemp -d` do próprio driver e com restauração garantida no `trap` (nunca `git stash`/`git checkout`, que mexeriam em trabalho alheio); (c) **conferir no arquivo** que a guarda sumiu (`grep` deve falhar) — senão abortar com "controle não aplicado"; (d) rodar o teste que cobre a regra (unit ou caso do driver de banco); (e) exigir ≥ 1 falha; (f) restaurar e exigir o teste verde de novo.
- [ ] 9.2.2 Mapa guarda → teste: `G-SETOR-CACHE`/`G-MAGIC`/`G-PATH`/`G-LIMITE-MIDIA` → `motorista-chat-rotas-unit`; `G-WEBHOOK-AUTH` → `hub-cmv-client-unit` e `hub-cmv-webhook-unit`; `G-HTTPS`/`G-SIMULADOR-PROD` → `hub-cmv-client-unit`; `G-SETOR-DB`/`G-POSSE`/`G-CHAVE-ENVIO`/`G-CPF-CLAIM`/`G-WEBHOOK-CONTATO`/`G-IDEMP-WEBHOOK`/`G-ATIVO-PUSH` → casos de `T/hub-chat-motorista-db.sh`.
- [ ] 9.2.3 Tabela em `EV/controle-negativo.md`: ID, arquivo:linha, teste, falhas sem a guarda (≥ 1), resultado restaurado (verde). Qualquer guarda com 0 falhas → criar o teste que falta antes de seguir.

### 9.3 Varredura de segredos e de CPF no diff `[C]`

- [ ] 9.3.1 `gitleaks` (guarda já configurada no repo, PR #246) sobre o diff `main...HEAD`: 0 achados.
- [ ] 9.3.2 `git diff main...HEAD` sem token, segredo real, CPF de 11 dígitos que não seja dado sintético de teste (`123.456.789-00`/fixtures). Registrar em `EV/gates.md`.

### 9.4 Revisao adversarial independente antes do PR `[C]`

Ref: CLAUDE.md §Rito do ciclo git etapa 1b; memória "revisão adversarial antes do PR"

- [ ] 9.4.1 Disparar revisão independente sobre `git diff main...HEAD` (subagente sem o contexto desta execução, recebendo só o diff, spec.md, plan.md e os 4 pilares: deduplicação, segurança, escalabilidade, performance), pedindo achados com arquivo:linha, severidade e caso que quebra; incluir o foco "decisões corretas isoladas que se cancelam juntas" (ex.: idempotência × encerramento × teto de mídia × conta desativada).
- [ ] 9.4.2 Medir cada achado antes de aceitar (reproduzir com teste ou leitura do código vivo); classificar procede / não procede / dívida já declarada; registrar em `EV/revisao-adversarial.md`.
- [ ] 9.4.3 Corrigir os que procedem com teste que falha antes e passa depois; reexecutar 9.1 e 9.2 nos arquivos tocados. Achado que fira um pilar bloqueia o PR até corrigido.
- [ ] 9.4.4 Redigir `EV/pr-body.md` (não abrir PR): o que muda, risco, verificação com números, fora de escopo (adaptador real se 10.1 seguir bloqueada; migração do cliente antigo; 11 cópias de `resolverContexto`), exceção ao Princípio II, webhook por HMAC sem carimbo de tempo (replay neutralizado pela idempotência — FR-050) e custódia do Token da Empresa como chave até o segredo dedicado (contrato §3), deduplicação no CMV dependente da entrega da `chaveIdempotencia` (T4) e contato duplicado possível em reenvio ambíguo até o upsert por `externalId` (contrato §5), e os achados que mudaram o produto. Último bloco: `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- [ ] 9.4.5 Commit `docs(chat-motorista): evidências de gates e revisão` com os arquivos de `EV/`.

---

## FASE 10 - Adaptador real do CMV (BLOQUEADO pela entrega da API do lado do cliente)

Ref: contracts/cmv-porta.md (mapeamento e fontes); `docs/plans/chat-motorista/CONTRATO-API-CMV-CLIENTE.md`;
spec FR-036, FR-050–FR-052; PLANO.md decisões 11–12. **BLOQUEIO HUMANO**: ao chegar aqui, se o operador
não tiver informado que o CMV entregou a API do contrato (§1 entregar mensagem, §2 entregar foto, §4
formato da lista de setores, §5 contato por `externalId` com resposta documentada — §3 é opcional),
registrar Decisão `--score 0` + `bloqueios.sh register` ("O CMV já entregou a API do lado do cliente?
Onde está a documentação da entrega?") e encerrar a onda em `bloqueio_humano`. Nada aqui chama o CMV
real (regra 2); os testes usam `fetch` falso com os exemplos **da documentação**, citados por artigo.

### 10.1 Registro das fontes da entrega `[A]`

- [ ] 10.1.1 Gravar `EV/cmv-contrato.md` com, para cada operação de contracts/cmv-porta.md, a fonte (artigo da skill `cmv-api` ou documento da entrega, com versão/data e seção) e as diferenças entre o que foi entregue e o proposto no contrato (nome de rota, campo, código `ERR_*`, limite). Diferença que mude banco, rota interna ou app → parar e registrar Decisão (não improvisar).

### 10.2 Transporte real `B/lib/cmv-transporte-real.js` `[A]`

- [ ] 10.2.1 Criar o módulo (único que conhece endpoints) com `fetch` nativo, base `CMV_CHAT_BASE_URL`, `Authorization: Bearer <CMV_CHAT_TOKEN>`, `redirect: 'error'`, e plugá-lo em `criarPortaCmv({ transporteReal })` (a porta passa a ficar ativa no modo real).
- [ ] 10.2.2 `listarSetores` → `GET /api/company/queues` (`api/api-listar-setores-da-empresa.md`) normalizando os campos documentados pela entrega do §4 para o DTO `Setor` (horário → `{dia, inicio, fim}[]`).
- [ ] 10.2.3 `salvarContato` → sem `contatoRef`: `POST /api/contacts` com `name`, `cpfcnpj` (só com `cpf`) e o `externalId` como a entrega do §5 definir (campo próprio ou `extraInfo [{name:'externalId', value}]` — `api/api-criar-contato.md`), lendo o `id` da resposta documentada; com `contatoRef`: `POST /api/contact/update` com `id`, `name`, `cpfcnpj` e **sem** `extraInfo` (`api/api-atualizar-contato.md`: ele substitui o conjunto).
- [ ] 10.2.4 `entregarMensagem` → rota do §1 (JSON `{contato:{externalId}, queueId: Number(setorId), body, chaveIdempotencia}`) e `entregarImagem` → rota do §2 (multipart, campo `medias`, `contato[externalId]`, `queueId`, `chaveIdempotencia`, `body` como legenda); resposta → `{atendimentoRef: String(ticketId), cmvMensagemId: String(mensagemId), ticketCriado, enviadaEm}`; códigos `ERR_*` da entrega → `negocio/CMV_RECUSOU` com o texto saneado; 429 → indisponível.
- [ ] 10.2.5 `baixarMidia` → GET na `mensagem.mediaUrl` (host já conferido pela porta), leitura em streaming abortando acima de 5 MB; anotar em `EV/cmv-contrato.md` o host real observado para `CMV_CHAT_MIDIA_HOSTS`.
- [ ] 10.2.6 Criar `B/tests/hub-cmv-transporte-real-unit.test.js` com `fetch` falso reproduzindo os exemplos da documentação (citados por artigo): rota, método, cabeçalho Bearer e corpo de cada operação; `extraInfo` ausente no update; normalização de setores; `ERR_*` → negócio saneado; 401 → credencial; 429/5xx/timeout → indisponível; redirect recusado; mídia acima de 5 MB abortada. Registrar em `test` e `test:hub:unit`.

### 10.3 Webhook real: conferências do primeiro aviso `[A]`

- [ ] 10.3.1 Com o primeiro aviso real (o operador cadastra o webhook — parada), conferir e registrar em `EV/cmv-contrato.md`: codificação do HMAC em `X-Assinatura-Conexao` (`hex` assumido); qual `acao` grava a mensagem da equipe no Chat Externo (`from_internal` ou `fila-data`); se `mensagem.body` ou `msg.message` traz o texto; presença de `contato.externalId` (§3). Divergência → ajustar `normalizarEvento`/`autenticarWebhook` **e** a fixture de 3.1.7, com o aviso real anonimizado (token, telefone e nome trocados) como nova fixture.
- [ ] 10.3.2 Se o CMV entregou o segredo dedicado (§3): só trocar o valor de `CMV_WEBHOOK_CHAVE_HMAC` (parada do operador) e remover do `EV/pr-body.md` a custódia do Token da Empresa; nenhuma mudança de código.

### 10.4 Recuperação de avisos perdidos (FR-052) `[A]`

Ref: `api/api-listar-entregas-do-webhook-da-conexao.md` (documentado hoje; não depende do contrato, mas só tem uso com o transporte real)

- [ ] 10.4.1 Migration `MIG/0137_chat_motorista_entregas.sql` (idempotente): `CmvSyncControle` ganha `webhook_seq_cursor bigint NULL`; função `hub_cmv_entregas_cursor(p_lease_token uuid, p_novo bigint)` (claim do worker, só com o lease de ciclo; `p_novo` nulo = só ler) devolvendo o cursor; caso no `T/hub-chat-motorista-db.sh`.
- [ ] 10.4.2 Operação de transporte `listarEntregas({ destino, desde, limite: 500 })` → `GET /api/webhook-da-conexao/entregas?destino=<url codificada>&desde=&limite=` devolvendo `{ ultimaSequencia, temMais, entregas: [{ sequencia, eventoId, corpo }] }` (simulador: lista dos avisos já gerados).
- [ ] 10.4.3 Em `executarCiclo`, no máximo a cada 5 min (carimbo em memória da instância com o lease): para cada entrega desde o cursor, `normalizarEvento(corpo)` + a mesma gravação da rota (extrair de `routes/cmv-webhook.js` uma função `processarEvento(evento, deps)` usada pelos dois — sem cópia), sem reconferir HMAC (a chamada é autenticada pelo nosso token); avança o cursor até `ultimaSequencia`, seguindo enquanto `temMais`. Cursor nulo (primeira vez) → grava `ultimaSequencia` sem reprocessar o histórico. `CMV_WEBHOOK_URL_PUBLICA` (URL exatamente como cadastrada no CMV) obrigatória para o passo; ausente → passo pulado com log único.
- [ ] 10.4.4 Testes em `hub-cmv-contato-sync-unit`: aviso perdido (sequência 41 → 43) entra pela recuperação e grava 1 mensagem; reprocessar avisos já gravados não duplica nem gera push (idempotência do banco); cursor nulo não reprocessa histórico; `temMais` encadeia páginas.

### 10.5 Gates do adaptador `[A]`

- [ ] 10.5.1 Rodar de novo 9.1, 9.2 (guardas `G-HTTPS`, `G-WEBHOOK-AUTH`) e 9.4 só sobre o diff desta fase; atualizar `contracts/cmv-porta.md` trocando cada "aguarda entrega do CMV" pela fonte de `EV/cmv-contrato.md`; commit `feat(chat-motorista): adaptador real do CMV`.

---

## Matriz de Dependencias

```mermaid
flowchart TD
    F1[Fase 1 - Fundacao e extracoes]
    F2[Fase 2 - Migration 0136]
    F3[Fase 3 - Porta do CMV e simulador]
    F4[Fase 4 - Setores, worker e alertas]
    F5[Fase 5 - Rotas do backend]
    F6[Fase 6 - App motorista]
    F7[Fase 7 - Tela Chat do app no hub]
    F8[Fase 8 - Integracao, roundtrip e E2E]
    F9[Fase 9 - Gates, controle negativo e revisao]
    F10[Fase 10 - Adaptador real do CMV - BLOQUEADO pela entrega da API]

    F1 --> F2
    F1 --> F3
    F2 --> F4
    F3 --> F4
    F4 --> F5
    F5 --> F6
    F5 --> F7
    F6 --> F8
    F7 --> F8
    F8 --> F9
    F9 --> F10
```

Ordem de execução linear recomendada: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10. As fixtures reais de
8.2 alimentam os testes 6.1.3 e 7.1.2: até lá esses testes usam payloads escritos a partir do contrato
e são re-apontados para as fixtures reais em 8.2.2.

## Resumo Quantitativo

| Fase | Tarefas | Subtarefas | Criticidade |
|------|---------|------------|-------------|
| 1 - Fundacao e extracoes | 4 | 13 | C/A |
| 2 - Migration 0136 | 6 | 36 | C/A |
| 3 - Porta do CMV e simulador | 2 | 15 | C/A |
| 4 - Setores, worker e alertas | 4 | 18 | C/A/M |
| 5 - Rotas do backend | 7 | 37 | C/A |
| 6 - App motorista | 6 | 21 | A |
| 7 - Tela Chat do app no hub | 3 | 10 | A/M |
| 8 - Integracao, roundtrip e E2E | 3 | 15 | C/A |
| 9 - Gates, controle negativo e revisao | 4 | 14 | C |
| 10 - Adaptador real do CMV | 5 | 14 | A |
| **Total** | **44** | **193** | - |

## Escopo Coberto

| Item | Descricao | Fase |
|------|-----------|------|
| US1 | Conversa do motorista com setor: envio texto/foto, resposta por webhook, push com deep link, polling, encerramento, fora de horário | 2, 5, 6, 8 |
| US2 | Tela Chat do app no hub: setores do CMV ao vivo, chave por setor, selo Novo, auditoria, permissão própria, corte grupo Movee | 2, 5, 7, 8 |
| US3 | Canal no CMV por gatilho nos 7 caminhos de cadastro, worker único com lease, CPF por caminho estreito, carga inicial com prioridade | 2, 4, 8 |
| FR-035–FR-037 | Porta única do CMV, simulador, erro único negócio × indisponível | 3 |
| FR-043/FR-044 | Envio idempotente por chave; CMV confirmou e gravação falhou | 2, 5, 6 |
| FR-045/FR-046 | Estados vazio/carregando/erro/setor desligado pelo push; WCAG 2.1 AA | 6, 7, 8 |
| FR-047/FR-048 | Monitoração no hub, alerta por e-mail (Resend existente), teto de 2 GB de fotos | 2, 4, 5, 7 |
| FR-049/FR-050 | Conta desativada sem push; webhook por HMAC `X-Assinatura-Conexao` (chave atual + anterior) | 2, 3, 5 |
| FR-051/FR-052 | Identidade por chave externa `conta-motorista-<id>`; recuperação de avisos perdidos pela listagem de entregas | 2, 3, 4, 5, 10 |
| Checklist T1–T14 | 14 lacunas técnicas fechadas (plan.md §Adendo) | 2, 4, 5, 6, 7 |
| Gates | órfãos, unit, vitest, tsc, next build, lint vs baseline, impeccable, drivers, gitleaks | 1, 9 |
| Controle negativo | 14 guardas de segurança com guarda anti-oco | 9 |
| Revisão adversarial | revisão independente sobre o diff antes do PR, achados medidos | 9 |

## Escopo Excluido

| Item | Descricao | Motivo |
|------|-----------|--------|
| Cliente antigo do CMV | `sendTextPRO`/`sendOfficial`/`internal/send` do `server.js` continuam como estão | Decisão 8 do PLANO: frente separada, com testes próprios |
| 11 cópias de `resolverContexto` | migração das rotas antigas para `lib/hub-rota.js` | fora desta entrega (declarado no plan) |
| Escritas em produção | conexão de Chat Externo "App Motorista" e Webhook da Conexão no CMV, Token da Conexão e chave HMAC no serviço, 0136 no banco de produção, `ModuloEntidade`, deploy, carga inicial | Paradas do operador pelo rito de 5 gates (plan.md §Paradas do operador) |
| PR, envio ao remoto, merge | abrir e mergear o PR | autorização por etapa do operador (rito git); a execução só redige `EV/pr-body.md` |
| Áudio, vídeo, documento, editar/apagar mensagem, "digitando", pesquisa de satisfação | funcionalidades de chat | Fora do escopo da v1 (spec) |
| Retenção de mensagens/fotos (LGPD) | política de expurgo | preferência registrada do operador: ele avisa quando for tratar |
| Re-codificação da foto no servidor | remover EXIF também no servidor | exigiria dependência nova; o app já re-codifica (decisão 6) |
