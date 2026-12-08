# Tarefas Chat do Motorista - chat-motorista

Escopo: backlog executável do escopo **Chat Externo nativo + CSS** (PLANO decisões 13–17; spec.md,
plan.md, research.md, data-model.md, contracts/, quickstart.md reescritos na onda 008). Entrega: outbox
de contatos no banco com worker único, webhook assinado que dispara push, tela "Chat do app" no hub que
grava os setores na conexão, card no app que abre a página do CMV, CSS da página do canal, testes,
controle negativo, revisão adversarial e as paradas do operador. O backlog anterior (FASES 2–10 da
tela própria de conversa) está no git até `36718ac` e **não** deve ser executado.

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

Plano fechado: cada subtarefa diz arquivo, função, contrato, teste e aceite. Quem executa **não decide
desenho**; se algo contradizer o código vivo, pare e registre Decisão. Abreviações: `B` =
`app_homologacao/backend`, `M` = `app_homologacao/frontend_motorista`, `V` = `app_homologacao/frontend_v2`,
`MIG` = `infra/hub/migrations`, `T` = `infra/hub/testes`, `EV` = `docs/specs/chat-motorista/evidencias`,
`CSSDOC` = `/root/.claude/plugins/marketplaces/chatmasterveloz/skills/cmv-painel-css-js`.

1. **Ancorar todo comando** com `cd /var/lib/envioMassa_homologacao/<dir> && …` (o cwd persiste e trava a guarda `session-scope`).
2. **Nada em produção** e **nenhum acesso ao CMV real** (nem pelas ferramentas MCP): testes com `fetch`/`https.request` injetados e drivers `hub-test-*`. Sem envio ao remoto, PR, merge ou deploy.
3. **Teste novo do backend** entra em `B/package.json` → `scripts.test`; prefixo `hub-` também em `scripts.test:hub:unit`; sem prefixo → classificar em `HUB_SEM_PREFIXO` ou `NAO_HUB` de `B/scripts/checar-testes-orfaos.js`. **Teste novo do app** (`M/**/*.test.ts`) entra em `M/package.json` → `scripts.test` (imports relativos com `.ts`). `V` usa vitest (descoberta automática).
4. **Marcadores de guarda**: a linha que implementa cada guarda leva `// guarda:<ID>` (JS) ou `-- guarda:<ID>` (SQL) na mesma linha. IDs: `G-WEBHOOK-AUTH`, `G-WEBHOOK-CLAIM`, `G-IDEMP-WEBHOOK`, `G-CPF-CLAIM`, `G-GRUPO`, `G-SETOR`, `G-HTTPS`.
5. **Logs**: nunca corpo/cabeçalho de requisição ou resposta, token, nome, CPF, telefone, CNPJ; só `operacao`, `codigo`, `status`, `resultado`, contagens, ids internos.
6. **Fatos do CMV** só de `contracts/cmv-api.md` e `contracts/cmv-webhook.md` (que citam research.md §1). Nenhum campo, endpoint ou cabeçalho fora deles.
7. **Textos de UI** literais de spec.md §Textos. Itens marcados D1–D4 usam o padrão da spec até o operador decidir.
8. **git**: `git add` por caminho explícito; conferir e reverter `package-lock.json` reescrito pelo container do Playwright; Conventional Commits com trailers `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` e `Claude-Session: https://claude.ai/code/session_01EqX9VtuLtGY5T6Dj6PyidK`.
9. **Builds pesados** (`next build`): `df -h /` ≥ 20 GB livres e swap ativa antes; abortar se não.

---

## FASE 1 - Fundacao (executada em `f5780ad`) e ajuste ao escopo novo

### 1.1 Baseline dos gates `[A]`

- [x] 1.1.1 `EV/baseline.md` com lint/tsc/testes de B, V, M e `git rev-parse --short HEAD`.
- [x] 1.1.2 `df -h /` e `swapon --show` anotados.
- [x] 1.1.3 Commit `docs(chat-motorista): baseline de gates`.

### 1.2 Extracao de `lib/imagem.js` (executada; REVERTER na 1.5) `[M]`

- [x] 1.2.1 `B/lib/imagem.js` com `detectarImagem`/`enviarFoto` movidos de `B/lib/campanha-dto.js`.
- [x] 1.2.2 `campanha-dto.js` reexporta com o comportamento antigo.
- [x] 1.2.3 `B/tests/hub-imagem-unit.test.js` registrado.
- [x] 1.2.4 `npm test` sem falha nova.

### 1.3 `lib/hub-rota.js` (mantido; consumidor na 5.2) `[A]`

- [x] 1.3.1 `criarRota({ modulo, limiteEscrita, exigirGrupoMovee })` em `B/lib/hub-rota.js`.
- [x] 1.3.2 Nenhuma rota existente migrada.
- [x] 1.3.3 `B/tests/hub-rota-unit.test.js` registrado.

### 1.4 Claims de servico no JWT (mantidas) `[C]`

- [x] 1.4.1 `cmvSyncWorker` → `hub_cmv_sync_worker`, `cmvWebhook` → `hub_cmv_webhook` em `B/lib/hub-postgrest-jwt.js`.
- [x] 1.4.2 Casos no teste (`=== true` só).
- [x] 1.4.3 Commit `refactor(hub): extrai imagem e hub-rota; claims do chat`.

### 1.5 Reverter `lib/imagem.js` (sem consumidor no escopo novo — research R15) `[M]`

- [x] 1.5.1 Restaurar em `B/lib/campanha-dto.js` as funções `detectarImagem` e `enviarFoto` exatamente como estavam em `ca5e4fa` (`git show ca5e4fa:app_homologacao/backend/lib/campanha-dto.js`), removendo o `require('./imagem')` e os reexports-envelope. Aceite: `git diff ca5e4fa -- B/lib/campanha-dto.js` vazio.
- [x] 1.5.2 `git rm B/lib/imagem.js B/tests/hub-imagem-unit.test.js`; tirar `tests/hub-imagem-unit.test.js` de `scripts.test` e `scripts.test:hub:unit` em `B/package.json`. Aceite: `grep -rn "lib/imagem\|hub-imagem-unit" B --include=*.js --include=*.json` vazio (fora de `node_modules`).
- [x] 1.5.3 `cd …/B && npm test`: 0 falhas; total = baseline 2406 + testes de `hub-rota`/`hub-postgrest-jwt` da FASE 1 (anotar o número em `EV/gates.md`). Commit `revert(hub): desfaz extração de lib/imagem (sem consumidor)`.

---

## FASE 2 - Migration 0136 (banco do hub)

Ref: data-model.md (integral). Arquivo único `MIG/0136_chat_motorista.sql`. Padrões a copiar: RLS sem política/sem GRANT (0085:39-41), claim de worker (`hub_jwt_push_worker`, 0061:32), módulo/permissão (0127:524-540), chamada de push (`hub_adiantamento_notificar`, 0127:~490-515).

### 2.1 Tabelas, RLS e RBAC `[C]`

- [x] 2.1.1 Cabeçalho: objetivo, link para `docs/specs/chat-motorista/`, e a frase literal da revogação do CPF (data-model.md, 2º parágrafo).
- [x] 2.1.2 Criar `ChatAppConfig`, `ContaMotoristaCmv` (+ índice parcial), `CmvSyncControle`, `CmvWebhookEvento` com as colunas/CHECKs/FKs de data-model.md; semear `ChatAppConfig(1)` e `CmvSyncControle(1)` com `ON CONFLICT DO NOTHING`.
- [x] 2.1.3 Cada tabela nova: `ENABLE ROW LEVEL SECURITY`, nenhuma `POLICY`, `REVOKE ALL … FROM PUBLIC, anon, authenticated`.
- [x] 2.1.4 `hub_jwt_cmv_sync_worker()` e `hub_jwt_cmv_webhook()` no padrão de `hub_jwt_push_worker()`.
- [x] 2.1.5 Módulo `chat_app` ("Chat do app"), permissão `chat_app.configurar`, vínculo a `admin_entidade` (padrão 0127:524-540, `ON CONFLICT DO NOTHING`); **não** inserir em `ModuloEntidade`.

### 2.2 Outbox de contatos `[C]`

- [x] 2.2.1 `hub_cmv_contato_enfileirar(p_conta_id int)` conforme data-model; `REVOKE ALL FROM PUBLIC`, sem GRANT.
- [x] 2.2.2 Os 3 gatilhos `AFTER … FOR EACH ROW` da tabela "Gatilhos" de data-model.md (em `ContaMotorista`, só quando `nome`, `telefone` ou `ativo` mudou — `IS DISTINCT FROM`).
- [x] 2.2.3 `hub_cmv_contato_reivindicar(p_lease uuid, p_limite int)` exatamente como data-model, com `-- guarda:G-CPF-CLAIM` na checagem da claim e `-- guarda:G-GRUPO` no filtro de grupo.
- [x] 2.2.4 `hub_cmv_contato_registrar(...)`, `hub_cmv_contato_carga_inicial()`, `hub_cmv_saude()`, `hub_cmv_alerta_registrar(...)`, `hub_cmv_expurgar()` conforme data-model (`hub_cmv_saude`/`alerta`/`expurgar` aceitam a claim do worker; `hub_cmv_saude` também `hub_adiantamento_tem_permissao('chat_app.configurar')`).

### 2.3 Webhook, push e config do hub `[C]`

- [x] 2.3.1 `hub_cmv_webhook_registrar(p_evento_id text, p_telefones text[], p_push boolean)` exatamente como data-model, com `-- guarda:G-WEBHOOK-CLAIM` na checagem da claim e `-- guarda:G-IDEMP-WEBHOOK` no `INSERT … ON CONFLICT DO NOTHING`; push por `hub_notificacao_enfileirar` (assinatura de 8 args **inalterada**), título e corpo de spec.md §Textos, `link` NULL.
- [x] 2.3.2 `hub_chat_app_config()` e `hub_chat_app_config_salvar(p_setor_ids int[], p_saudacao text)` conforme data-model (erro `VALIDACAO` com `ERRCODE='22023'`; permissão negada `42501`).
- [x] 2.3.3 GRANT/REVOKE exatamente como a seção "GRANT" de data-model; `SET search_path = public, pg_temp` em toda função.

### 2.4 Teste de banco `T/hub-chat-motorista-db.sh` `[C]`

- [x] 2.4.1 Copiar a estrutura de `T/hub-campanhas-db.sh` (sobe `hub-test-*`, aplica migrations por `infra/hub/scripts/migrate.sh`, claims por `set_config('request.jwt.claims', …)`), `PASS/FAIL` por caso, exit ≠ 0 se algum falhar.
- [x] 2.4.2 Idempotência: 0136 aplicada 2× sem erro; `SchemaMigration` 1 linha.
- [x] 2.4.3 Fila: INSERT direto em `ContaMotorista` (caminho só-SQL) → 1 linha `pendente prioridade 1`; UPDATE de `nome`/`telefone` e CPF por `hub_entregador_documento_gravar` → `pendente`; UPDATE de outra coluna → sem efeito; vínculo tardio `Entregador.motorista_id` → `pendente`; carga inicial → `prioridade 0` sem rebaixar existentes; reivindicação devolve prioridade 1 antes de 0; 2ª reivindicação com outro token durante o lease → vazio; conta fora do grupo → `inelegivel`; sem telefone → `sem_telefone`; `ativo=false` → `inelegivel`; `registrar` com lease errado → nada muda; 8ª falha → `erro`; `CONTATO_SEM_ID` → `erro` direto; `reprocessar` volta a `pendente`.
- [x] 2.4.4 CPF: `hub_cmv_contato_reivindicar` sem claim e com claim `motorista_cnpj` → 42501; `SELECT` direto em `ContaMotoristaCmv`/`CmvWebhookEvento` como `authenticated` → negado; `hub_cmv_saude()` sem coluna de nome/CPF/telefone.
- [x] 2.4.5 Webhook: sem claim → 42501; mesmo `eventoId` 2× → `push` depois `repetido`, 1 `Aviso`; `p_push=false` → `registrado`, 0 `Aviso`; telefone de 2 contas → `ambiguo` e `push_ambiguo+1`; telefone sem conta → `sem_vinculo`; conta inativa → `sem_vinculo`; 2º push da mesma conta em < 2 min (outro `eventoId`) → `cooldown`; `webhook_ultimo_em` atualizado em todos; chamadores antigos de `hub_notificacao_enfileirar` seguem gravando `NotificacaoMotorista`.
- [x] 2.4.6 Config: sem permissão → 42501; ids repetidos/negativos/51 itens/saudação vazia ou 1001 chars → `VALIDACAO`; salvar devolve `antes`/`depois`.
- [x] 2.4.7 Rodar o driver; saída resumida em `EV/db.md`; commit `feat(hub): migration 0136 do chat do motorista` (0136 + driver + evidência).

---

## FASE 3 - Cliente da API do CMV

### 3.1 `B/lib/cmv-client.js` `[C]`

Ref: contracts/cmv-api.md (integral)

- [x] 3.1.1 `criarClienteCmv({ env = process.env, fetchImpl = fetch, httpsRequest = https.request, log = console })` e instância padrão lazy; `ativo()` conforme contrato; base sem `https://` → `ativo()===false` e log único `[cmv] integração desligada: base_url_sem_https` (`// guarda:G-HTTPS`).
- [x] 3.1.2 As 5 operações da tabela "Operações", Bearer `CMV_CHAT_TOKEN`, `AbortSignal.timeout(CMV_TIMEOUT_MS)`; `buscarContato` por `httpsRequest` com corpo JSON num GET (R4) e timeout equivalente (`req.setTimeout` → `destroy`).
- [x] 3.1.3 `CmvErro` e classificação da seção "Erros"; nenhuma exceção do transporte propaga; log só `[cmv] operacao=… codigo=… status=…`.
- [x] 3.1.4 Funções puras exportadas: `extrairLista`, `extrairId`, `montarNomeContato` (contrato §Nome do contato), `variantesTelefoneBR(s)` (contrato do webhook, passo 3), `assinaturaConfere(corpoBuffer, cabecalho, chave)` → boolean com `crypto.timingSafeEqual` e sem atalho por tamanho (`// guarda:G-WEBHOOK-AUTH` fica na rota que a chama — 5.1.2).
- [x] 3.1.5 `B/tests/hub-cmv-client-unit.test.js`: 401/403 → `CREDENCIAL_RECUSADA`; 429/500/timeout/rede → `CMV_INDISPONIVEL`; 422 → `CMV_RECUSOU` sem mensagem; `http://` → `ativo()===false` e zero chamadas; `atualizarConexao` envia **só** `queueIds` e `greetingMessage` (sem `whatsappId`); `criarContato` sem CPF omite `cpfcnpj`; `buscarContato` manda corpo `{"number":…}` em GET e 404 → `null`; `extrairLista` com array, `{queues:[…]}`, `{data:[…]}`, itens inválidos descartados; `extrairId` com `id` número/string, `contact.id`, `data.id`, ausente → `null`, string com espaço → `null`; `montarNomeContato` com/sem CPF e espaços duplos; `variantesTelefoneBR` com 13 e 12 dígitos, sem DDI 55, com máscara; `assinaturaConfere` certo/1 byte alterado/cabeçalho ausente/tamanho diferente/sem prefixo `sha256=`; espião de log nunca recebe token, CPF, telefone ou nome. Registrar em `test` e `test:hub:unit`.
- [x] 3.1.6 Commit `feat(chat-motorista): cliente da API do CMV`.

---

## FASE 4 - Worker de contatos e alertas

### 4.1 `B/lib/cmv-contato-sync.js` `[C]`

Ref: data-model.md §Funções; research R2, R3, R5; spec FR-004, FR-005, FR-007

- [x] 4.1.1 `sincronizarConta(linha, { cliente })`: `montarNomeContato(linha.nome, linha.cpf)`; `id = linha.contato_ref ?? extrair de cliente.buscarContato(linha.telefone)`; com id → `atualizarContato`; sem id → `criarContato` e `id = resposta`; `id` nulo após criar → `{ situacao:'falha', erroCodigo:'CONTATO_SEM_ID' }` (sem re-POST); `CmvErro` → `{ situacao:'falha', erroCodigo: erro.codigo }`; sucesso → `{ situacao:'sincronizado', contatoRef: id, cpfPendente }`. CPF/telefone só em variável local.
- [x] 4.1.2 `executarCiclo({ rpc, cliente, dormir, leaseToken, agora })`: se `!cliente.ativo()` → nada (log único `[cmv-sync] cliente desligado; fila aguardando`); JWT `generateHubPostgrestJWT({ cmvSyncWorker: true })`; `hub_cmv_contato_reivindicar(lease, 50)`; por linha `sincronizarConta` + `hub_cmv_contato_registrar`, `await dormir(1000)` entre contas; lote cheio → reivindica o próximo no mesmo ciclo; exceção de uma conta não para o lote; ao fim `hub_cmv_expurgar()`, `hub_cmv_saude()` e alertas (4.1.3). Log por ciclo: `[cmv-sync] ciclo processadas=N falhas=M`.
- [x] 4.1.3 `avaliarAlertas(saude, { agora, horasWebhook })` pura → motivos: `erro` se `comErro > alerta_erro_qtd` e (`alerta_erro_em` nulo ou > 6 h); `webhook` se `webhook_ultimo_em` não nulo, mais velho que `horasWebhook` (env `CMV_ALERTA_WEBHOOK_HORAS`, padrão 24) e `alerta_webhook_em` nulo ou > 6 h. `dispararAlertas` envia por `enviarEmail` de `B/lib/resend-email.js` se `CMV_ALERTA_EMAIL` existe (assunto/texto fixos sem PII — `erro`: "[Chat do app] Contas com erro no contato do CMV" / "<N> contas estão com erro ao criar o contato no CMV. Veja em Chat do app no hub."; `webhook`: "[Chat do app] O CMV parou de avisar respostas" / "Nenhum aviso do webhook do CMV desde <dd/mm hh:mm>. Confira o webhook da conexão App Motorista.") e chama `hub_cmv_alerta_registrar` mesmo sem destinatário; falha de e-mail não derruba o ciclo.
- [x] 4.1.4 `iniciarTick({ intervaloMs = 30000 })` com flag de reentrada e `unref()`; `pararTick()`.
- [x] 4.1.5 Em `B/server.js`, logo após `adiantamentoWorker.iniciarTick()` (~linha 2918): `require('./lib/cmv-contato-sync').iniciarTick()` em `try/catch` com log `[cmv-sync] tick não iniciado`.
- [x] 4.1.6 `B/tests/hub-cmv-contato-sync-unit.test.js` com `rpc`/`cliente` falsos: contato achado → `atualizar` sem `criar`; não achado → `criar`; `contato_ref` conhecido → nem busca; criar sem id → `CONTATO_SEM_ID` e 1 só `criar`; 2 ciclos da mesma conta → 1 `criar`; 50 linhas → 2º lote; erro numa conta não para as outras; `dormir(1000)` entre contas; cliente desligado → 0 chamadas a `reivindicar`; `avaliarAlertas` nas janelas de 6 h, `erro` sem aumento não repete, `webhook` nulo nunca dispara; sem destinatário → registra carimbo e não chama `enviarEmail`; nenhuma chamada a `log` contém os dígitos do CPF/telefone semeados. Registrar em `test` e `test:hub:unit`.
- [x] 4.1.7 Commit `feat(chat-motorista): worker de contatos do CMV e alertas`.

---

## FASE 5 - Rotas do backend

### 5.1 `B/routes/cmv-webhook.js` `[C]`

Ref: contracts/cmv-webhook.md (integral)

- [x] 5.1.1 Router com `express.raw({ type: 'application/json', limit: '1mb' })` e `rateLimit` (600/min por IP, padrão de `B/server.js:14`); montar em `B/server.js` como `app.use('/api/v1/integracoes/cmv/webhook', …)` **antes** de `app.use(express.json())` (~linha 233). Conferir no `V/app/api/[...path]/route.ts` que `/v1/*` chega ao backend com o prefixo certo em produção (`HUB_BACKEND_URL`/`BACKEND_URL`); se não chegar, pare e registre Decisão.
- [x] 5.1.2 Sequência 1–5 do contrato; a linha `if (!assinaturaConfere(...)) return res.status(401)…` leva `// guarda:G-WEBHOOK-AUTH`; RPC com JWT `generateHubPostgrestJWT({ cmvWebhook: true })`; o objeto parseado não sai da função; log só `[cmv-webhook] resultado=<r>`.
- [x] 5.1.3 Fixture `B/tests/fixtures/cmv-aviso-resposta-atendente.json` = exemplo `from_internal` de `API/api/webhooks-da-conexao.md` com `fromMe:true`, `mensagem.fromMe:true`, `mensagem.userId:5`, `token_origin:"TOKEN-FALSO"`. `B/tests/hub-cmv-webhook-unit.test.js` com os casos de contracts/cmv-webhook.md §Testes + chave ausente → 503 + JSON inválido assinado → 400 + `eventoId` ausente → `ignorado` sem RPC. Registrar em `test` e `test:hub:unit`.

### 5.2 `B/routes/hub-chat-app.js` `[A]`

Ref: contracts/hub-chat-app.md (integral)

- [x] 5.2.1 Router com `criarRota({ modulo: 'chat_app', limiteEscrita, exigirGrupoMovee: true })` de `B/lib/hub-rota.js`; `GET /` e `PUT /` com permissão `chat_app.configurar`; montar em `B/server.js` como `app.use('/api/v1/hub/chat-app', …)` junto de `/api/v1/hub/campanhas` (~linha 2848).
- [x] 5.2.2 `GET` conforme contrato (junta `listarSetores` + `hub_chat_app_config` + `hub_cmv_saude`; CMV fora → `cmvDisponivel:false`; desligado → 503).
- [x] 5.2.3 `PUT` conforme contrato: validação; cada id em `listarSetores()` atual (`// guarda:G-SETOR`); `atualizarConexao` → `hub_chat_app_config_salvar` → `registrarAuditoria` (`B/lib/hub-auditoria.js`, ação `chat_app.setores`); recusa do CMV → 502 sem gravar.
- [x] 5.2.4 `B/tests/hub-chat-app-rotas-unit.test.js` (stubs de `req/res`, cliente e rpc falsos): GET feliz, CMV fora, desligado; PUT feliz grava e audita na ordem; id desconhecido → 400 sem chamar o CMV; saudação vazia → 400; CMV recusa → 502 sem `config_salvar` nem auditoria; sem permissão/fora do grupo → 403 (via `criarRota`). Registrar em `test` e `test:hub:unit`.

### 5.3 Configuração documentada `[A]`

- [x] 5.3.1 Acrescentar as variáveis de contracts/cmv-api.md §Configuração (valores vazios, comentário de uso, "segredo — só na config do serviço") ao exemplo de env do backend do hub (`infra/hub/.env.hub.*.example`; se o backend legado tiver exemplo próprio, também). Aceite: nenhum valor real.
- [x] 5.3.2 `cd …/B && npm test` (0 falhas, verificador de órfãos verde); commit `feat(chat-motorista): webhook do CMV e tela Chat do app (backend)`.

---

## FASE 6 - Frontends

### 6.1 App motorista: card "Fale com a Movee" `[A]`

Ref: spec US1, FR-001, §Textos; plan §Frontends. Antes de codar, abrir `M/app/(app)/movimento/page.tsx` e anotar em `EV/ui.md` onde ficam os cards da home e que nenhum já leva ao atendimento (regra "mostrar onde a informação já aparece" do CLAUDE.md).

- [x] 6.1.1 `M/lib/chat-externo.ts`: `urlChatExterno(valor)` pura → a URL se começar com `https://` e `new URL` aceitar, senão `null`. `M/lib/chat-externo.test.ts` (vazio, `http://`, `javascript:`, inválida, válida) registrado no `scripts.test`.
- [x] 6.1.2 `M/components/card-fale-com-a-movee.tsx`: lê `urlChatExterno(process.env.NEXT_PUBLIC_CHAT_EXTERNO_URL)`; `null` → não renderiza; senão `<a href target="_blank" rel="noopener noreferrer">` com o visual de plan §Frontends (tokens de `M/app/globals.css`, nada de cor fixa nova), título/subtítulo de spec §Textos, ícone de conversa do mesmo pacote de ícones já usado na home, `min-height` ≥ 44 px, foco visível, texto acessível "(abre em nova janela)" visualmente oculto.
- [x] 6.1.3 Inserir o card em `M/app/(app)/movimento/page.tsx` logo abaixo do card de resumo da semana (posição do protótipo). Conferir como `NEXT_PUBLIC_*` chega ao build do `M` (Dockerfile/`ARG`) e documentar em `EV/ui.md` a linha exata que o operador usa na P3.
- [x] 6.1.4 `cd …/M && npm test && npx tsc --noEmit` (0 falhas, 0 erros); lint conforme baseline (indisponível no M — anotar). `next build` com o check de disco/swap. Detector impeccable sobre o card: 0 achados.

### 6.2 Hub: tela "Chat do app" `[A]`

Ref: contracts/hub-chat-app.md; spec US2, §Textos. Antes de codar, anotar em `EV/ui.md` que nenhuma tela do hub mostra hoje setores do CMV nem saúde de contatos.

- [x] 6.2.1 `V/lib/hub/chat-app-api.ts`: `obterChatApp()` e `salvarChatApp({ setorIds, saudacao })` com os tipos do contrato (todos os campos obrigatórios; sem `any`) e mapa de erro (`CMV_RECUSOU`, `CMV_INDISPONIVEL`, `CMV_DESLIGADO`, `SETOR_DESCONHECIDO`, `VALIDACAO`) → textos de spec §Textos.
- [x] 6.2.2 `V/app/hub/dashboard/chat_app/page.tsx` no padrão das telas do hub (cabeçalho, carregando, erro): lista de setores com `Switch` "aparece no app" (id gravado sem nome → linha "Setor removido do Chat Master Veloz (id N)" para desmarcar), campo de saudação obrigatório (1..1000, contador), botão Salvar desabilitado com CMV fora/sem mudança/saudação inválida, painel de saúde com os 9 números do contrato (datas em `dd/mm hh:mm`, "nunca" quando nulo).
- [x] 6.2.3 Navegação do módulo `chat_app` no mesmo lugar e padrão dos outros módulos do hub (exibida só com o módulo ativo e a permissão).
- [x] 6.2.4 `V/lib/hub/chat-app-api.test.ts` (vitest): mapeamento de cada erro; corpo do PUT exatamente `{setorIds, saudacao}`.
- [x] 6.2.5 `cd …/V && npx vitest run && npx tsc --noEmit && npm run lint` (lint vs baseline: 0 erro novo); `next build` com o check de disco/swap; detector impeccable 0 achados; commit `feat(chat-motorista): card do chat no app e tela Chat do app no hub`.

---

## FASE 7 - CSS da pagina do canal Chat Externo

### 7.1 `infra/cmv/chat-externo-app-motorista.css` `[A]`

Ref: spec US4, FR-008; plan §CSS (mapa protótipo → âncora); `CSSDOC/references/docs/12-chat-externo.md`; protótipo `/tmp/claude-0/-var-lib-envioMassa-homologacao/c02e4d55-7f43-462f-ae4c-3a33f05f9238/scratchpad/chat-design/project/Main.dc.html` (se o scratchpad sumiu, usar só o mapa do plan).

- [x] 7.1.1 Cabeçalho comentado: onde colar ("CSS do Chat Externo", Configurações › Empresas › editar a empresa › aba Configurações; **não** no "CSS desta empresa"), catálogo WS-30.388.0, regra do prefixo, tema escuro não documentado, como desfazer (apagar entre os marcadores), o que não foi testado no painel (L6/D4).
- [x] 7.1.2 Um bloco `/* CMV-INICIO app-motorista: <nome> */ … /* CMV-FIM */` por linha do mapa do plan, com os valores do mapa; **todo** seletor começa por `.custom-css-chat-app[data-canal-estado]`; fundo e texto na mesma regra; sem `.Mui*`, `.jss*`, `out`/`in`.
- [x] 7.1.3 Gates do CSS: `python3 CSSDOC/scripts/conferir_seletores.py infra/cmv/chat-externo-app-motorista.css` exit 0; `grep -v '^\s*/\*\|^\s*\*\|CMV-' arquivo | grep '{' | grep -vc '^\.custom-css-chat-app\[data-canal-estado\]'` = 0 (toda regra com o prefixo — ajustar o grep se houver lista de seletores com vírgula, conferindo cada item). Saídas em `EV/css.md`.
- [x] 7.1.4 Commit `feat(chat-motorista): CSS da página do Chat Externo`.

---

## FASE D1 - Link do push abre o chat (dec-051)

- [x] D1.a `M/app/(app)/chat/page.tsx`: redireciona (`window.location.replace`) para `urlChatExterno(NEXT_PUBLIC_CHAT_EXTERNO_URL)`; sem URL → estado vazio com link para `/movimento`. A decisão vive em `urlChatExterno` (já testada em `chat-externo.test.ts`); o M não tem vitest/jsdom (usa `node --test`).
- [x] D1.b Migration 0136: `notificacaomotorista_link_chk` recriada (padrão 0127) com `'/chat'`; `hub_cmv_webhook_registrar` grava `link='/chat'`, corpo "A equipe da Movee respondeu. Abra o chat para ver.". Allowlists do backend (`LINK_ALLOWLIST_FIXO`) e do app (`notificacao-link.ts` + teste) ganharam `/chat`.
- [x] D1.c Conferido: `lib/hub-push-worker.js` NÃO copia `link` (payload = `{avisoId,titulo,corpo}`) e o `sw.ts` NÃO lê `data.url` do payload (abre `/avisos/<id>` fixo). Com `sw.ts` intocável, o toque no push do SO continua em `/avisos/<id>`; a lista de notificações do app já navega a `/chat`. **DECISAO-PENDENTE:** honrar o link no push exige mexer no `sw.ts` e no worker (decisão 18 do PLANO previa "ajuste no service worker"; a ordem da dec-051 diz que o `sw.ts` não muda).
- [x] D1.d `hub-chat-motorista-db.sh`: link `/chat` gravado e aceito; `/chat/1`, `/admin` e URL externa recusados; controle negativo (allowlist sem `/chat` recusa `/chat`) com guarda anti-oco e restauração conferida. 77 PASS / 0 FAIL.
- [x] D1.e spec (§Textos, D1), research R10, plan (§D1) e quickstart atualizados.

---

## FASE 8 - Integracao e E2E

### 8.1 Driver de integração `T/hub-chat-motorista-integration.sh` `[C]`

- [x] 8.1.1 Copiar a estrutura de `T/hub-motorista-360-integration-homolog.sh` (sobe `hub-test-*` com backend e frontend_v2, `CMV_EMPRESA_TOKEN` de teste gerado no próprio script, `CMV_API_BASE_URL` vazio → worker e tela desligados).
- [x] 8.1.2 Casos: aviso assinado com a fixture de 5.1.3 enviado **pelo proxy do frontend_v2** (`/api/v1/integracoes/cmv/webhook`) → `200 push` para uma conta semeada com o telefone do `sender` e 1 `AvisoEntrega`/`NotificacaoMotorista`; mesmo aviso de novo → `repetido`; assinatura com 1 byte alterado → 401 e 0 linha nova em `CmvWebhookEvento`; `fromMe:false` → `registrado`; `GET /api/v1/hub/chat-app` sem CMV → 503 `CMV_DESLIGADO`; varredura do log do backend do teste: nenhuma ocorrência de `TOKEN-FALSO`, do telefone nem do CPF semeado.
- [x] 8.1.3 Saída resumida em `EV/integracao.md`.

### 8.2 E2E de navegador `[A]`

- [x] 8.2.1 Hub: `V/tests/e2e-hub-chat-app/hub-chat-app.spec.ts` + `V/playwright.config.hub-chat-app.ts` (`testDir: './tests/e2e-hub-chat-app'`) + driver `T/hub-chat-app-e2e-browser.sh` (copiar `T/hub-campanhas-e2e-browser.sh`; container oficial do Playwright), com `page.route` stubando `/api/v1/hub/chat-app` **com todos os campos obrigatórios do contrato**: lista e alterna setores, saudação obrigatória desabilita Salvar, salvar envia `{setorIds, saudacao}` e mostra "Setores do chat atualizados.", 502 mostra o texto de recusa, `cmvDisponivel:false` desabilita Salvar e mostra o aviso, setor sem nome aparece para desmarcar; axe sem violação AA.
- [x] 8.2.2 App: caso no E2E do app motorista existente (padrão de `T/hub-motorista-push-e2e-browser.sh`) com `NEXT_PUBLIC_CHAT_EXTERNO_URL=https://exemplo.invalid/e?x=1` no build de teste: card visível, `href` igual, `target="_blank"`, `rel` contém `noopener`; build sem a variável → card ausente.
- [x] 8.2.3 Reverter `package-lock.json` reescrito pelo container; saídas em `EV/e2e.md`; commit `test(chat-motorista): integração e E2E` (drivers, specs, configs, evidências).

---

## FASE 9 - Gates, controle negativo e revisao adversarial

### 9.1 Gates com números `[C]`

- [x] 9.1.1 Em `EV/gates.md`, contra `EV/baseline.md`: B `npm test` (verificador de órfãos exit 0), M `npm test` + `tsc`, V `vitest` + `tsc` + lint (0 erro novo), `next build` de M e V, detector impeccable 0 achados, drivers `hub-chat-motorista-db.sh`, `hub-chat-motorista-integration.sh`, `hub-chat-app-e2e-browser.sh` e o E2E do app, `conferir_seletores.py` exit 0.

### 9.2 Controle negativo com guarda anti-oco `[C]`

- [x] 9.2.1 Para cada ID da regra 4: comentar/neutralizar a linha marcada; **conferir no arquivo** que o padrão sumiu (abortar se não sumiu); rodar o teste que a cobre; exigir ≥ 1 falha; restaurar e conferir `git diff` vazio. Mapa: `G-WEBHOOK-AUTH` → `hub-cmv-webhook-unit` e 8.1; `G-WEBHOOK-CLAIM`, `G-IDEMP-WEBHOOK`, `G-CPF-CLAIM`, `G-GRUPO` → `hub-chat-motorista-db.sh`; `G-SETOR` → `hub-chat-app-rotas-unit`; `G-HTTPS` → `hub-cmv-client-unit`. Tabela ID → falhas com a guarda removida → falhas restaurada em `EV/controle-negativo.md`.

### 9.3 Varredura de segredos e de dados pessoais no diff `[C]`

- [x] 9.3.1 `git diff main...HEAD` sem token, Token da Empresa, CPF/telefone reais ou corpo de aviso real; gitleaks (guarda do PR #246) verde; `grep -rn "console\.\(log\|error\|warn\)" B/lib/cmv-*.js B/routes/cmv-webhook.js B/routes/hub-chat-app.js` revisado linha a linha contra a regra 5. Resultado em `EV/gates.md`.

### 9.4 Revisão adversarial independente antes do PR `[C]`

- [x] 9.4.1 Revisor independente (subagente sem acesso a esta conversa, só ao diff `main...HEAD`, à spec e aos contratos) julga pelos 4 pilares + rito 1b; cada achado **medido** antes de aceitar (procede / não procede / dívida declarada), com a medição em `EV/revisao.md`. Achado procedente que fira um pilar bloqueia o PR: corrigir, repetir 9.1–9.3 do que foi tocado.
- [x] 9.4.2 Rascunho do corpo do PR em `EV/pr.md`: o que muda, riscos aceitos (spec §Riscos), verificação com números, fora do escopo, D1–D4 e o que a FASE 1 reverteu. Sem abrir PR (autorização por etapa).

### 9.5 D1b - toque no push abre o link `[C]`

- [x] 9.5.1 D1b - toque no push abre o link: worker inclui `link` (de `NotificacaoMotorista.link`, migration `0137` so ao claim do worker) no payload `{avisoId, titulo, corpo, link?}`; `app/sw.ts` abre o `link` se `linkPermitido` (mesma allowlist de `lib/notificacao-link.ts`), senao `/avisos/<id>`. Testes: `hub-push-worker-unit` (com/sem link/falha de leitura), `app/sw.test.ts`, `lib/notificacao-link.test.ts`; controle negativo com guarda anti-oco. Evidencia em `EV/gates.md` e `EV/pr.md`.

---

## FASE 10 - Paradas do operador (rito de produção)

Cada subtarefa abaixo é **bloqueio humano**: o orquestrador registra `bloqueios.sh register` com a
pergunta e encerra a onda; ninguém executa por conta própria.

### 10.1 CMV: conexão, webhook e Token da Empresa `[C]`

- [ ] 10.1.1 P1 — (2026-12-07: conexão "App Motoristas" id 161, `externalchat_inc`, 5 setores, sem saudação e token da CONEXÃO já criados pelo operador — o token salvo na conexão 161 é o TOKEN DA CONEXÃO (salvo e válido; vai em `CMV_CHAT_TOKEN`, não é o HMAC); falta confirmar página de entrada, desligar "Prefiro não informar meu telefone" e informar o link `e=`) criar a conexão Chat Externo "App Motorista" (token, página de entrada, sem "Prefiro não informar meu telefone"); informar o link `e=`.
- [ ] 10.1.2 P2 — (2026-12-07: Token da Empresa AINDA NÃO gerado; sem ele não há HMAC do webhook) gerar o Token da Empresa (conferir antes que nenhuma integração depende do atual — F14) — **inferência do Opus (2026-12-07, a confirmar pelo operador aqui):** o envio em massa da Movee usa token de CONEXÃO (`sendTextPRO` sem `whatsappId`/`connectionId`; a doc só exige conexão informada com o Token da Empresa), então gerar o Token da Empresa não deve afetar o envio em massa e cadastrar o webhook da conexão com a URL de contracts/cmv-webhook.md.

### 10.2 Segredos, CSS e conferência real `[C]`

- [ ] 10.2.1 P3 — `CMV_*` na config do serviço; build do M com `NEXT_PUBLIC_CHAT_EXTERNO_URL`; abrir "Chat do app", salvar setores, conversar com telefone de teste; registrar em `EV/p3.md` (só ids/nomes de setor e resultados — nunca token) o formato real das respostas (L5) e se o contato pré-criado casou (L3).
- [ ] 10.2.2 P4 — colar o CSS no campo "CSS do Chat Externo" e conferir entrada e conversa no celular (L6 → responder D4).

### 10.3 Migration, deploy e carga `[C]`

- [ ] 10.3.1 P5 — merge (squash) antes do deploy; migrations 0136 e 0137 no `hub_homolog` com `pg_dump -t` antes; build dos 3 serviços da `main` com tag `<rótulo>-<sha7>`, `docker service update --image` com rollback anotado, smoke e prova de bundle (URL do chat no bundle do M); `ModuloEntidade` do `chat_app` para a entidade Movee.
- [ ] 10.3.2 P6 — `SELECT hub_cmv_contato_carga_inicial();` e acompanhar o painel até a fila zerar.

---

## Matriz de Dependencias

```mermaid
graph TD
    F1[1.5 Reverter imagem] --> F9
    F2[FASE 2 Migration 0136] --> F4[FASE 4 Worker]
    F2 --> F5[FASE 5 Rotas]
    F3[FASE 3 Cliente CMV] --> F4
    F3 --> F5
    F5 --> F6[FASE 6 Frontends]
    F5 --> F8[FASE 8 Integracao e E2E]
    F6 --> F8
    F7[FASE 7 CSS] --> F9[FASE 9 Gates e revisao]
    F4 --> F9
    F8 --> F9
    F9 --> F10[FASE 10 Paradas do operador]
```

| Tarefa | Depende de | Paralelizável com |
|---|---|---|
| 1.5 | — | 2, 3, 7 |
| 2.x | — | 3, 7 |
| 3.1 | — | 2, 7 |
| 4.1 | 2, 3 | 5, 7 |
| 5.1, 5.2 | 2, 3 | 4, 7 |
| 6.1 | — (não depende do backend) | 2–5, 7 |
| 6.2 | 5.2 (contrato) | 6.1, 7 |
| 7.1 | — | tudo até 8 |
| 8.x | 5, 6 | 7 |
| 9.x | 1.5, 4, 7, 8 | — |
| 10.x | 9 | — |

## Resumo Quantitativo

| Fase | Tarefas | Subtarefas | Concluídas |
|---|---|---|---|
| 1 | 5 | 16 | 13 |
| 2 | 4 | 19 | 19 |
| 3 | 1 | 6 | 0 |
| 4 | 1 | 7 | 7 |
| 5 | 3 | 9 | 0 |
| 6 | 2 | 9 | 4 |
| 7 | 1 | 4 | 4 |
| 8 | 2 | 6 | 0 |
| 9 | 4 | 5 | 0 |
| 10 | 3 | 6 | 0 |
| **Total** | **26** | **87** | **13** |

## Escopo Coberto

| Item | Fase |
|---|---|
| Outbox de contatos com nome+CPF por telefone, idempotente (US3) | 2, 3, 4 |
| Webhook assinado → push "Nova resposta no chat" (US5) | 2, 3, 5 |
| Tela "Chat do app": setores na conexão + saudação + saúde (US2) | 2, 3, 5, 6 |
| Card "Fale com a Movee" no app (US1) | 6 |
| CSS da página do canal (US4) | 7 |
| Alerta por e-mail (FR-007) | 4 |
| Reversão do que a FASE 1 deixou sem consumidor | 1 |
| Gates, controle negativo, revisão adversarial | 9 |
| Paradas do operador | 10 |

## Escopo Excluido

| Item | Motivo |
|---|---|
| Tela própria de conversa, mensagens/fotos no hub, envio pelo app | decisão 13 |
| Abrir a página dentro do app (iframe/webview) | não documentado (L1) |
| Pré-preencher telefone no link `e=` | não documentado (L2) |
| Deep link do push direto para o chat | D1 (padrão: detalhe do aviso) |
| Recuperar avisos perdidos pela API de entregas | push perdido tem dano baixo; `CmvWebhookEvento` permite somar depois |
| Campo `iframe` da conexão (ficha do motorista no hub) | bônus P7; exige rota de ficha por telefone e o formato do que o CMV anexa ao endereço não é documentado |
| Migrar as chamadas antigas do `server.js` ao cliente novo | decisão 8 |
| Verificação do telefone digitado na página | risco aceito (decisão 15) |
