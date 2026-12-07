# Research: chat-motorista

Phase 0 do `/plan`. Cada decisão foi tomada **depois de ler o código existente** (caminhos e linhas
citados) e é julgada pelos quatro pilares pétreos do operador: **deduplicação (D), segurança (S),
escalabilidade (E) e performance (P)**. Decisões de produto do
[`PLANO.md`](../../plans/chat-motorista/PLANO.md) não são reabertas aqui. Todo fato do CMV cita o
artigo da documentação oficial (skill `cmv-api`, caminho relativo a `references/docs/`) ou, quando
depende da API nova, o `CONTRATO-API-CMV-CLIENTE.md` ("contrato §N", **aguarda entrega do CMV**)
(FR-036). Realinhamento de 2026-12-07: Decision 16.

Technical Context sem `NEEDS CLARIFICATION`: toda a stack é a já em produção (Node 20 + Express 4,
PostgREST sobre o banco do hub, Next.js nos dois frontends). Nenhum eixo estrutural é decidido aqui —
a feature não introduz linguagem, framework, banco ou serviço novo.

---

## Decision 1: Porta de integração com o CMV (`lib/cmv-client.js`) + simulador

**Decision**: um único módulo `app_homologacao/backend/lib/cmv-client.js` expõe as operações do
sistema (lista na [contracts/cmv-porta.md](contracts/cmv-porta.md)) com DTOs próprios, configuração
(`CMV_CHAT_BASE_URL`, `CMV_CHAT_TOKEN`, `CMV_CHAT_TIMEOUT_MS`), tempo limite por `AbortController`,
classificação de erro (`negocio` × `indisponivel`, FR-037) e saneamento de mensagem de erro (remove
padrão de CPF antes de propagar ou logar). O transporte é escolhido **uma vez, no carregamento**:

- `CMV_CHAT_MODO=simulador` → `lib/cmv-simulador.js` (em memória; grava evidência em JSONL quando
  `CMV_SIMULADOR_EVIDENCIA` aponta um arquivo — mesmo padrão dos mocks de `infra/hub/mocks/*`, que
  gravam em `/data/*.jsonl`). Usado pelos testes unitários (injeção por `deps`, padrão
  `DEFAULT_DEPS` de `lib/hub-push-worker.js:79-86`) e pelos ambientes `hub-test-*`/`hub-dev`.
- qualquer outro valor → transporte real (`lib/cmv-transporte-real.js`, FASE 10), mapeado em
  [contracts/cmv-porta.md](contracts/cmv-porta.md). Até a API do contrato ser entregue, cada operação
  real lança `CmvErro{tipo:'indisponivel', codigo:'CONTRATO_A_CONFIRMAR'}`
  — o sistema degrada como "CMV indisponível" (caminho já exigido pelos edge cases), nunca inventa rota.
- Guarda de boot: modo simulador com `NODE_ENV=production` **recusa subir** a integração (loga e deixa
  o chat indisponível) — o simulador nunca atende motorista real.

**Rationale**: D — as chamadas de setores, contatos, atendimentos e mensagens convergem num ponto
(FR-035); ligar o transporte real mexe num arquivo só. S — token e URL só no
servidor; mensagem de erro do CMV saneada antes de sair. E/P — timeout curto (padrão 10 s) evita
segurar conexões do Express em CMV lento.
**Alternatives considered**: (a) mock HTTP em `infra/hub/mocks/cmv-mock` — rejeitado *agora* porque
exigiria desenhar rotas HTTP de um contrato que ainda não conhecemos (seria inventar API); entra
quando a doc oficial chegar, como teste de contrato do adaptador real. (b) Reusar `sendTextPRO`/
`internal/send` de `server.js` — fora do escopo por decisão do operador (as chamadas antigas ficam
como estão) e são de outro canal (envio em massa).

## Decision 2: Setores — cache de 60 s, single-flight, stale-if-error (`lib/cmv-setores.js`)

**Decision**: `obterSetores({forcar})` mantém em memória `{lista, obtidoEm}` por 60 s; uma única
`Promise` em voo é compartilhada por chamadas simultâneas (single-flight); falha do CMV devolve a
última lista válida com `obtidoEm` antigo (stale-if-error) e só lança erro se nunca houve lista. A
configuração `ChatSetorApp` entra no **mesmo snapshot** (lida junto, também 60 s), e a instância que
salva a configuração invalida o seu snapshot na hora. `setoresHabilitados()` = interseção CMV ∩
habilitados; `situacaoHorario(horario, agora)` é função pura (fuso `America/Sao_Paulo` via
`Intl.DateTimeFormat`, sem dependência nova). Não existe aviso de alteração de cadastro de Setor
(`api/webhooks-da-conexao.md`, `api/webhook-de-setor.md` — ausência): a renovação é só pelo TTL e pelo
salvar da tela do hub.

**Rationale**: P/E — SC-007 (mil motoristas no mesmo minuto ⇒ ≤ 1 consulta ao CMV por instância) e
FR-008; a leitura da configuração também deixa de custar uma ida ao PostgREST por motorista. S — o
filtro de habilitados é aplicado no servidor; o envio revalida contra a mesma lista (FR-011).
FR-006 (≤ 60 s) é satisfeito pelo TTL.
**Alternatives considered**: cache no banco/Redis — rejeitado (não há Redis no stack; o requisito é
por instância); TTL menor — mais chamadas ao CMV sem ganho de requisito.

## Decision 3: Regra de situação de horário (FR-007)

**Decision**: o horário do setor chega do CMV por dia (medido no MCP em 2026-12-07; o formato da
resposta de `GET /api/company/queues` aguarda entrega do CMV — contrato §4);
o adaptador o normaliza para `{ dia: 0..6, inicio: 'HH:MM', fim: 'HH:MM' }[]` (vazio = fechado no
dia; `00:00–24:00` todos os dias = 24h). Rótulos, calculados em São Paulo: aberto 24h nos 7 dias →
"Atende 24h"; aberto agora → "Atende até <fim>" (ex.: "Atende até 18h"); fechado → próxima abertura:
hoje "Abre às <h>", amanhã "Abre amanhã às <h>", depois "Abre <dia abreviado> às <h>"
(ex.: "Abre seg. às 8h"); sem nenhuma faixa → "Sem horário definido" (fechado, envio permitido —
FR-025). Horas inteiras sem ":00" ("8h"), quebradas com minutos ("8h30").
**Rationale**: P — cálculo puro, O(faixas). D — uma função só, usada pelo app e pelo hub.
**Alternatives considered**: calcular no cliente — rejeitado pelo FR-007 (fuso e relógio do aparelho).

## Decision 4: Canal do motorista — outbox por gatilho + tabela única com lease

**Decision**: tabela **única** `"ContaMotoristaCmv"` (uma linha por conta) guarda o vínculo
conta→contato **e** o pedido pendente (situação, tentativas, próxima tentativa, lease). Gatilhos
`AFTER` enfileiram pela função `hub_cmv_contato_enfileirar(conta_id)` (upsert que consolida —
FR-027):

| Gatilho | Tabela / evento | Motivo |
|---|---|---|
| `trg_contamotorista_cmv_insert` | `"ContaMotorista"` AFTER INSERT | cadastro (os 7 caminhos — FR-026) |
| `trg_contamotorista_cmv_nome` | `"ContaMotorista"` AFTER UPDATE OF nome (quando muda) | nome (FR-027) |
| `trg_entregadordoc_cmv` | `"EntregadorDocumento"` AFTER INSERT OR UPDATE OF cpf | CPF (FR-027) |
| `trg_entregador_cmv_vinculo` | `"Entregador"` AFTER INSERT OR UPDATE OF motorista_id (quando passa a não-nulo) | CPF que chega pelo vínculo tardio (G3 da 0123) |

O último gatilho não está no PLANO, mas sem ele a conta vinculada depois ao `Entregador` que já tem
CPF ficaria "CPF pendente" para sempre (o CPF é por `Entregador` — `0085_*.sql:28-37`; o vínculo é
`"Entregador".motorista_id`, ex.: `0086_*.sql:161`).

**Rationale**: D — os 7 caminhos (2 em JS, 5 em SQL) criam canal sem nenhuma alteração; uma tabela em
vez de duas (PLANO citava `CmvContatoFila` + `ContaMotoristaCmv`) elimina join e uma política RLS a
mais, sem perder nenhum campo das duas entidades da spec. S — RLS ligada, **sem política e sem GRANT**
(padrão de `EntregadorDocumento`, `0085:39-41`, e `NotificacaoMotorista`, `0068:84-86`). E — upsert
por PK nunca acumula linhas por conta.
**Alternatives considered**: chamar o CMV em cada caminho de cadastro (7 lugares, 5 em SQL) —
rejeitado pelo PLANO e pelo pilar D; `LISTEN/NOTIFY` — o backend fala com o banco só por PostgREST
HTTP, sem sessão persistente (`0011_importacao_arquivo.sql:6-13`).

## Decision 5: Exclusão mútua do processamento sem `pg_try_advisory_lock`

**Decision**: o backend **não** tem driver Postgres (só PostgREST HTTP; `package.json` sem `pg`) —
lock de sessão não existe para ele, como já registrado em `0011_importacao_arquivo.sql:6-13`. O
contrato do FR-039-INFRA-LOCK ("uma instância processa por ciclo; as demais pulam") é cumprido por **lease de
ciclo** numa linha única `"CmvSyncControle"(id=1)`: a RPC `hub_cmv_contato_reivindicar(p_lease_token,
p_limite)` faz `UPDATE … SET lease_ate = now()+90s, lease_token = p WHERE id = 1 AND (lease_ate <
now() OR lease_token = p)`; sem linha afetada devolve vazio (a instância pula o ciclo). Com o lease,
reivindica até 50 contas `pendente` com `proxima_tentativa_em <= now()` por `FOR UPDATE SKIP LOCKED`
e marca cada uma `processando` com o mesmo `lease_token` — padrão idêntico ao de
`hub_push_reivindicar` (`0061_push_avisos.sql:577-600`). O resultado só é gravado se o `lease_token`
ainda bate (`hub_push_registrar_resultado`, `0061:610-640`).
**Rationale**: S/E — SC-006 (zero duplicado) garantido por linha **e** por ciclo; o lease de ciclo
também mantém o ritmo global de 1 conta/s (FR-032) mesmo com várias réplicas. D — reusa o padrão de
lease + SKIP LOCKED já em produção (push, adiantamento `0067:2047-2142`, repasse `0108:589`).
**Alternatives considered**: só SKIP LOCKED por linha (sem lease de ciclo) — sem duplicata, mas N
réplicas multiplicariam o ritmo contra o CMV; `pg_try_advisory_xact_lock` — liberado no fim da RPC,
não cobre o processamento HTTP que vem depois.

## Decision 6: Worker de canais (`lib/cmv-contato-sync.js`)

**Decision**: `setInterval` de 30 s iniciado no boot do `server.js` (mesmo ponto de
`adiantamentoWorker.iniciarTick()`, `server.js:2918`), lote ≤ 50, **sequencial a 1 conta/s** sempre
(o volume normal é baixo; a carga inicial herda o mesmo ritmo sem modo especial). Para cada conta:
uma única operação `salvarContato({chaveExterna, contatoRef, nome, cpf})` — sem `contato_ref`,
`POST /api/contacts` com `name`, `cpfcnpj` e `extraInfo` `externalId`; com ele, `POST /api/contact/update`
(Decision 16). Nome por função pura `montarNomeContato(nome, cpf)` (FR-028). Falha → backoff
`min(30 s · 2^(n-1), 1 h)`; na 8ª falha, situação `erro` (FR-031), com `erro_codigo` de um enum fixo
(nunca texto do CMV, que poderia ecoar o nome com CPF). Claim nova `hub_cmv_sync_worker` emitida
**só** por este módulo (padrão `hubPushWorker`/`adiantamentoWorker`, `lib/hub-postgrest-jwt.js:60-79`).
`garantirCanal(contaId)` (FR-034) reusa a **mesma** função de sincronização de uma conta, por uma RPC
que reivindica só aquela linha; se outra instância a tiver em voo, espera até 5 s pela conclusão.
**Rationale**: D — um processo para fila e primeiro envio (FR-034 "sem caminho paralelo"). S — CPF só
existe na memória deste módulo, entre a RPC e a chamada ao CMV. E/P — nenhum serviço novo, como o
push (`lib/hub-push-worker.js:7-9`).
**Alternatives considered**: worker em container separado — viola "sem agendador externo"
(FR-038-INFRA-SCHED) e Constitution V (serviço novo sem necessidade).

## Decision 7: Elegibilidade — só contas do grupo Movee ganham canal

**Decision**: a RPC de reivindicação só entrega ao worker contas com
`hub_cnpj_do_grupo_movee(cnpj_prestador)` verdadeiro (função já usada pela sincronização legada,
`0123_sync_motorista_legado.sql:45-71`). Conta fora do grupo vai para a situação `inelegivel` (não
conta nas métricas do hub e não chama o CMV); volta à fila quando um gatilho do Decision 4 dispara
de novo (ex.: vínculo com `Entregador` do grupo) ou quando o motorista envia a primeira mensagem
(`garantirCanal`, que reavalia).
**Rationale**: S/LGPD — o app é exclusivo do grupo Movee (CLAUDE.md, "Regras de domínio — App
Motorista"), e o CMV é da equipe Movee: mandar nome + CPF de motorista de outro tenant a uma
plataforma de terceiro seria vazamento sem finalidade. Mesmo princípio da regra "uploads de outras
empresas não devem poluir a base `Motorista`". E — menos chamadas ao CMV.
**Alternatives considered**: canal para toda `ContaMotorista` (leitura literal do FR-026) —
rejeitado pela minimização de dados; filtrar no gatilho — o vínculo com empresa pode chegar depois do
`INSERT` (G3 da 0123), então o gatilho não sabe ainda.

## Decision 8: CPF por caminho estreito

**Decision**: a única função que devolve CPF é a RPC de reivindicação do worker (`SECURITY DEFINER`,
exige `hub_jwt_cmv_sync_worker()`; `REVOKE ALL … FROM PUBLIC` e `GRANT EXECUTE` só a `authenticated`,
com a claim conferida dentro). O CPF vem do único `Entregador` da conta — `"Entregador".motorista_id`
tem índice único parcial (`idx_entregador_motorista_id_unico`, `0021_*.sql:52-58`), então o
`LEFT JOIN "Entregador" … LEFT JOIN "EntregadorDocumento"` devolve no máximo um CPF. O CPF não é persistido em nenhuma tabela nova;
`"ContaMotoristaCmv".cpf_pendente` guarda só o booleano. Logs do worker usam `conta_id`.
`registrarAuditoria` já remove padrão de CPF por valor (`lib/hub-auditoria.js:49-52`).
**Rationale**: S — FR-030/SC-008; revoga a regra da 0085 **só** para este uso (decisão 3 do PLANO),
registrado no cabeçalho da migration.
**Alternatives considered**: view mascarada — o CMV precisa do CPF completo (FR-028).

## Decision 9: Conversa e mensagens no banco do hub

**Decision**: `"ChatConversa"` (uma por conta × setor, `UNIQUE (conta_motorista_id, setor_id)`) e
`"ChatMensagem"` (`bigserial` = cursor monotônico do `?desde`). Mensagens de sistema guardam um
**código** (`novo_atendimento`, `encerrado`) e o nome do atendente; o texto exibido é montado na
leitura com o nome **atual** do setor (FR-017). Acesso do app só por RPCs `SECURITY DEFINER` que
resolvem a conta pela claim `motorista_cnpj` (padrão de `routes/motorista-campanhas.js:7-11,38` e
`hub_jwt_motorista_cnpj()` da 0061); tabelas com RLS ligada e sem política.
**Rationale**: S — FR-010 (identidade só da sessão). P — `?desde` por índice `(conversa_id, id)`;
não lidas por índice parcial `WHERE autor = 'equipe' AND lida_em IS NULL`. E — polling de 10 s com
resposta vazia barata.
**Alternatives considered**: WebSocket/SSE — PLANO decidiu polling; estado no aparelho — quebra o
"dois aparelhos veem o mesmo".

## Decision 10: Webhook do CMV (`POST /integracoes/cmv/webhook`)

**Decision**: rota pública autenticada pela assinatura documentada do Webhook da Conexão:
`X-Assinatura-Conexao: sha256=<HMAC-SHA256 do corpo bruto>` com o Token da Empresa como chave
(`api/api-listar-entregas-do-webhook-da-conexao.md`), comparada em tempo constante
(`crypto.timingSafeEqual`) contra `CMV_WEBHOOK_CHAVE_HMAC` e `CMV_WEBHOOK_CHAVE_HMAC_ANTERIOR`
(FR-041-INFRA-KEY). A verificação é função pura da porta, a mesma no simulador e no real. Corpo lido com `express.raw` na rota, limite 256 KB (para
permitir HMAC do corpo bruto). `cmv.normalizarEvento()` devolve o DTO interno; a gravação é uma RPC
(`hub_chat_evento_registrar`, claim nova `hub_cmv_webhook`, emitida só pela rota após o segredo
conferir) que insere com `ON CONFLICT (cmv_mensagem_id) DO NOTHING` (`mensagem.id`) e, **só se inseriu**, enfileira a
notificação na mesma transação — SC-009 (uma mensagem ↔ uma notificação) garantido pelo banco.
Respostas: segredo inválido → 401 sem corpo explicativo; malformado → 400 genérico; atendimento
desconhecido → 200 + log sem PII (evita reenvio infinito).
**Rationale**: S — FR-018/019/041, sem oráculo de erro. D — a notificação reusa
`hub_notificacao_enfileirar` (Decision 11). E — idempotência no banco, sem cache de chaves.
**Alternatives considered**: segredo estático na URL (ramo "senão" da decisão 7) — descartado, a
doc oferece HMAC; conferir o `token_origin` do corpo contra o Token da Conexão — descartado como
autenticação (o token viaja no corpo de todo aviso; HMAC prova o corpo inteiro).

## Decision 11: Notificação push reaproveitando a infra de avisos

**Decision**: reusar `hub_notificacao_enfileirar` (`0127_campanhas.sql:363-410`), que cria `"Aviso"`
(origem `sistema`) + `"AvisoEntrega"` por inscrição; o envio é o worker em produção
(`lib/hub-push-worker.js`, disparado por `processarAviso(avisoId)` em fire-and-forget, como
`routes/hub-avisos.js`). Migration aditiva:
1. categoria `chat` na allowlist `aviso_categoria_chk` (`0068:42-44`) — `NotificacaoMotorista` não
   muda, porque o canal `chat` não grava nela;
2. parâmetro novo `p_canal text DEFAULT 'caixa'` em `hub_notificacao_enfileirar`: `'caixa'` mantém o
   comportamento atual (grava `NotificacaoMotorista`); `'chat'` **não** grava na caixa de
   notificações (o chat tem contador próprio — evitaria dois selos para o mesmo evento) e grava
   `"Aviso".link_push` (coluna nova, mesma allowlist de link + `^/chat/[A-Za-z0-9_-]{1,64}$`);
3. o worker inclui `url` no payload quando `link_push` existe; o service worker do app
   (`frontend_motorista/app/sw.ts:101-138`) usa `payload.url` se passar em `linkPermitido`
   (`lib/notificacao-link.ts`, que ganha o padrão `/chat/...`), senão cai em `/avisos/<id>` como hoje.
Texto do push **sem conteúdo da conversa**: título fixo "Nova resposta no chat" (revisto em
2026-12-07 — plan.md §Adendo T15; antes "<Setor> respondeu"), corpo "Toque para ver a
mensagem." — o `"Aviso"` é legível na tela de avisos do hub (`aviso_select_por_escopo`,
`0061:162-165`), então copiar a mensagem para lá vazaria a conversa; a listagem do hub
(`routes/hub-avisos.js:238`) passa a excluir `categoria = chat`.
**Rationale**: D — nenhum segundo caminho de push; existing callers intactos pelo `DEFAULT`.
S — conteúdo da conversa fora do payload e da tela de avisos. E — o worker já faz lote, lease e
retry.
**Alternatives considered**: chamar `web-push` direto do webhook — duplicaria VAPID, allowlist SSRF
(`lib/hub-push-endpoint.js`) e retry; inserir `Aviso` à mão numa função do chat — duplicaria ~20
linhas de SQL de `hub_notificacao_enfileirar`.

## Decision 12: Imagens — validação reaproveitada, arquivo no volume de uploads

**Decision**: extrair `detectarImagem(buf, maxBytes)` e `enviarFoto(res, …)` de `lib/campanha-dto.js:309-425`
para `lib/imagem.js` (campanhas passa a importar de lá, comportamento idêntico, com o seu teto de
512.000 bytes); o chat usa o mesmo detector com teto de 5 MB (FR-013: tipo pelo conteúdo, JPEG/PNG/
WebP; o `Content-Type` declarado pelo cliente é ignorado). Corpo `multipart/form-data` (texto +
imagem opcional numa requisição só) por `multer` `memoryStorage` com `limits: { fileSize: 5 MB,
files: 1, fields: 3 }` — mesmo padrão de `routes/motorista.js:46` e do `api.uploadFile` do app
(`frontend_motorista/lib/api.ts`). Arquivo gravado com `mode 0o600` (diretório `0o700`) em
`<uploads>/chat/<conversaId>/<uuid>` — `<uploads>` é o diretório-pai de `UPLOADS_DIR`
(`lib/hub-import-storage.js:24-25`), que no container cai no volume montado em `…/app_homologacao/uploads`
(`infra/hub/compose.hub.homolog.yml:165`; o volume de produção `envio_massa_hub_uploads` tem o ponto
de montagem confirmado pelo operador antes do deploy — compose de produção não está no repo); nome do arquivo nunca vem do cliente (padrão
`caminhoArmazenamento`, `lib/hub-import-storage.js:42-44`). Leitura por
`GET …/midia/:mensagemId` sem extensão na URL (o service worker do app cacheia por extensão de
imagem, `app/sw.ts:63-66`), com `Cache-Control: private` e `X-Content-Type-Options: nosniff`, após a
RPC conferir que a mensagem é da conta da sessão. Envio ao CMV: `cmv.entregarImagem({buffer, mime, …})`
→ multipart, campo `medias` (contrato §2, no molde de `api/api-chat-externo-enviar-arquivo.md`).
**Rationale**: D — um detector de imagem no repo, não dois. S — magic bytes, teto de bytes antes do
parse, nome gerado no servidor, sem path traversal. P/E — 5 MB em base64 pelo PostgREST (como as
fotos de prêmio, ≤ 500 KB) incharia o banco e o tráfego; arquivo no volume não.
**Alternatives considered**: base64 no banco (padrão das fotos de prêmio) — aceitável a 500 KB, não a
5 MB × volume de chat; `express.raw` (padrão da foto de prêmio) — exigiria duas requisições
(texto e imagem) para uma mensagem só.

## Decision 13: Contexto de rota do hub sem 12ª cópia

**Decision**: `resolverContexto` + montagem da cadeia de rota estão copiados em 11 arquivos
`routes/hub-*.js` (ex.: `routes/hub-campanhas.js:53-101`). A rota nova usa um helper extraído
`lib/hub-rota.js` (`criarRota({modulo, rotuloLog})` → `rota(rotulo, permissao, fn, {escrita, extras})`),
cópia fiel da versão de campanhas, com uma opção `exigirGrupoMovee` que aplica o mesmo corte de
`resolverContextoAvisos` (`routes/hub-avisos.js:126-158`: `mesmoGrupoQue(entidadeAtiva, 6, {})` →
403 `FORA_DO_GRUPO_MOVEE`) — o CMV e os setores são da equipe Movee, então só entidade do grupo
configura. Migrar os 11 arquivos antigos fica **fora** desta entrega (frente separada, declarada no PR).
**Rationale**: D — não aumentar a duplicação; S — a reconferência da permissão na entidade ativa do
token continua idêntica.
**Alternatives considered**: copiar mais uma vez — fere o pilar D; refatorar os 11 agora — risco
alto, fora do escopo.

## Decision 14: Rate limit e tamanho

**Decision**: `express-rate-limit` (já instalado) com `keyGenerator` pelo CNPJ da sessão (padrão
`routes/motorista-campanhas.js:29-36`): envio 20/min (FR-014, resposta 429
`LIMITE_MENSAGENS` com a mensagem amigável); leitura 120/min (polling de 10 s = 6/min por conversa,
folga para lista + setores); webhook 600/min por IP; hub escrita 60/15 min por usuário (padrão
campanhas). Texto 1–2.000 caracteres após `trim` (FR-012); `CHECK` no banco também.
**Rationale**: S — abuso contido no servidor; P — rejeição antes de qualquer I/O.

## Decision 15: Exceção documentada ao Princípio II da constitution (rota pública)

**Decision**: o webhook é a primeira rota machine-to-machine pública do backend. O Princípio II diz
que rotas públicas se limitam a login/register/refresh. A rota é autenticada (segredo compartilhado,
tempo constante, rotação) mas não por `authenticateToken`, porque o chamador é o CMV, não um usuário.
Registrada como exceção (Governance: "Exceções registradas no PR que as introduz, com rationale e
prazo de revisão") em Complexity Tracking do plan. Autenticação: HMAC do corpo (Decision 10).
**Rationale**: o requisito FR-018 foi aprovado pelo operador; não existe forma de o CMV apresentar um
JWT de usuário do hub.
**Alternatives considered**: polling do backend no CMV em vez de webhook — dobraria a latência
(SC-002: 15 s) e a carga no CMV.

## Decision 16: Realinhamento à documentação oficial do CMV (2026-12-07)

**Contexto**: PLANO.md decisões 11–12; fatos e fontes na tabela de Clarifications/Realinhamento de
spec.md. Canal: Chat Externo, conexão "App Motorista"; a conversa entra pela API do lado do cliente
proposta em `CONTRATO-API-CMV-CLIENTE.md`.

**Decision** (técnica, fechada):

1. **Porta menor** (D): `abrirAtendimento` + `enviarTexto`/`enviarImagem` viram
   `entregarMensagem`/`entregarImagem` (contrato §1/§2): o CMV escolhe ou abre o ticket e devolve
   `ticketId`/`ticketCriado`. `localizarContato` + `criarContato` + `atualizarContato` viram
   `salvarContato`. A RPC `hub_chat_atendimento_definir` some: o ticket chega junto da confirmação e é
   gravado por `hub_chat_mensagem_registrar_envio` (uma ida ao banco a menos por envio — P).
2. **Identidade por chave externa** (S, FR-051): `conta-motorista-<id>`, em `extraInfo` no
   `POST /api/contacts` documentado e em `contato.externalId` na entrega. O telefone não é verificado
   no Chat Externo (contrato, "Por que é preciso") e sai do caminho.
3. **Contato no cadastro** pelo `POST /api/contacts` documentado (`api/api-criar-contato.md`):
   `name` = `montarNomeContato` ("Nome Completo — CPF 123.456.789-00", formato aprovado pelo
   operador), `cpfcnpj` = 11 dígitos em campo próprio (omitido sem CPF). Atualização por
   `POST /api/contact/update` só com `name`/`cpfcnpj` (sem `extraInfo`, que a doc diz substituir o
   conjunto). Lacunas declaradas: a resposta de criar não é documentada (o `id` fica NULL e a
   atualização espera o contrato §5) e não há busca por chave externa — reenvio depois de timeout
   ambíguo pode criar contato duplicado até o CMV entregar o upsert por `externalId` (contrato §5).
4. **Idempotência do envio**: `chaveIdempotencia` do contrato §1 (24 h). O risco T4 (duplicata no CMV
   em reenvio por timeout) some quando o CMV entregar; até lá vale o simulador.
5. **Webhook**: HMAC documentado (Decision 10). O Token da Empresa "vale por toda a empresa" e é
   trocado na hora (`recursos/token-da-empresa-em-configuracoes.md`): guardá-lo só como chave de HMAC
   aumenta o que um vazamento do backend entrega, por isso o contrato §3 passa a pedir um segredo
   dedicado **no mesmo cabeçalho e algoritmo** (troca só de configuração). Avisos recusados no
   intervalo de troca são recuperados pela listagem de entregas (FR-052).
6. **Normalizador único** (D): `normalizarEvento` lê o formato documentado (`acao`, `fromMe`,
   `chamadoId`, `queueId`, `mensagem.id/body/mediaType/mediaUrl`, `enviadoEm`); o simulador emite esse
   mesmo formato. Só `fromMe: true` em `from_internal`/`fila-data` é resposta da equipe; `closed` é
   encerramento; o resto é `ignorado`. O nome do atendente não vem no aviso (`autorNome` = null; a UI
   usa o nome do setor). `setor_alterado` some.
7. **Ticket transferido de Setor**: a equipe pode mover o ticket (`action_from_user`); se o CMV o
   reaproveitar na entrega de outro Setor, `hub_chat_mensagem_registrar_envio` solta o mesmo
   `atendimento_ref` da conversa antiga da mesma conta (o `UNIQUE` não quebra). Respostas da equipe
   seguem pelo `chamadoId`.
8. **Resolução de aviso sem ticket conhecido**: por `chamadoId`; se não achar e o aviso trouxer
   `contato.externalId` (contrato §3) + `queueId`, pela conversa `(conta, setor)` — fecha a janela em
   que a resposta chega antes de o ticket ser gravado.

**Rationale**: os quatro pilares — menos operações e uma RPC a menos (D/P), identidade e
autenticação com fonte (S), recuperação de avisos sem fila nova (E).
**Alternatives considered**: (a) WebChat/Chat Externo pela página da plataforma — rompe a tela
aprovada (decisão 11); (b) `POST /api/tickets/createTicketAPI` + envio por `ticketId` — recusado na
conexão de Chat Externo (`api/api-criar-ticket.md`); (c) conexão de API comum por telefone — o
telefone não é a identidade do motorista e não é verificado.
