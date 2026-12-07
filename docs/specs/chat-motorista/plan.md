# Implementation Plan: Chat do motorista com os setores da operação

**Feature**: `chat-motorista` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)
**Decisões de produto**: [`docs/plans/chat-motorista/PLANO.md`](../../plans/chat-motorista/PLANO.md) (não reabertas)
**Artefatos**: [research.md](research.md) · [data-model.md](data-model.md) ·
[contracts/](contracts/) · [quickstart.md](quickstart.md)

## Summary

O motorista conversa pelo app com setores do Chat Master Veloz (CMV); a equipe responde pela tela de
atendimentos do CMV. O backend Express ganha: uma **porta única** para o CMV (`lib/cmv-client.js`,
mapeada à doc oficial do CMV e ao contrato da API do lado do cliente, simulador para testes), um **cache de setores** de 60 s com
single-flight e stale-if-error, rotas do app (setores, conversas, mensagens, mídia), um **webhook**
idempotente que grava a resposta e reusa a **infra de push em produção**, uma tela de configuração no
hub e um **worker** que cria o contato de cada motorista no CMV a partir de uma fila no banco
alimentada por **gatilhos** (os 7 caminhos de cadastro passam a criar canal sem mudar). Tudo no stack
atual, sem serviço, banco ou dependência nova. Cada escolha é justificada pelos pilares
**deduplicação · segurança · escalabilidade · performance** em research.md (Decisions 1–15).

## Technical Context

**Language/Version**: Node.js 20 (`node:20-alpine`, `Dockerfile.hub`) no backend; TypeScript 5 / Next.js
16.3.8 nos frontends — tudo já em produção.
**Primary Dependencies**: já instaladas — express 4, express-rate-limit 6, multer 2, jsonwebtoken 9,
web-push 3 (backend); Base UI + shadcn (frontend_v2); Serwist (frontend_motorista). **Nenhuma nova.**
**Storage**: PostgreSQL do hub via PostgREST (migration `0136_chat_motorista.sql`); imagens no volume
de uploads do backend (`<uploads>/chat/…`).
**Testing**: `node --test` (unit, backend — registrar em `scripts.test`/`test:hub:unit`, gate
`scripts/checar-testes-orfaos.js`); vitest (frontends); drivers `infra/hub/testes/*.sh` (integração
com banco real + simulador do CMV; Playwright em container para os navegadores).
**Target Platform**: Docker Swarm no VPS (serviços existentes `…_backend_homologacao` e
`…_frontend_v2_homologacao` + app motorista), atrás do Traefik — sem serviço novo (fonte: constitution Princípio V; CLAUDE.md "Rito de produção").
**Project Type**: web-service + 2 frontends web (painel hub e PWA do motorista).
**Performance Goals**: SC-002 (resposta visível ≤ 15 s com tela aberta; push ≤ 1 min); SC-007
(≤ 1 consulta de setores ao CMV por instância por minuto com 1.000 motoristas); polling de 10 s com
resposta vazia por índice; SC-005 (canal em ≤ 5 min).
**Constraints**: CPF nunca fora do processamento de canais (FR-030); envio a setor não habilitado
recusado no servidor (FR-011); nada exibido como enviado sem confirmação do CMV (FR-024); escrita em
produção é parada do operador (rito de 5 gates).
**Scale/Scope**: contas de motorista na ordem de milhares (o número exato de `ContaMotorista` do grupo
Movee é medido pelo operador antes da carga inicial; a 1 conta/s, 3.600 contas levam ~1 h); 5–6
setores no CMV hoje; volume de chat a medir após o lançamento (o desenho não depende dele: polling
por índice e push em fila).

`NEEDS CLARIFICATION` restantes: **0**. Realinhado em 2026-12-07 à documentação oficial do CMV
(skill `cmv-api`; research Decision 16): o que é documentado (contatos, setores, formato e assinatura
do webhook, listagem de entregas) está mapeado em `contracts/cmv-porta.md`; o que depende da API do
lado do cliente (`CONTRATO-API-CMV-CLIENTE.md`) fica isolado no transporte real (FASE 10, **aguarda
entrega do CMV**) e não bloqueia nenhuma outra parte.

## Constitution Check

*GATE: passou antes do Phase 0; re-checado após o Phase 1 (abaixo).*

| Princípio | Status | Notas |
|-----------|--------|-------|
| I. Segurança de Autenticação & Segredos | PASS | App usa o cookie httpOnly existente (`authenticateMotorista`); hub, o cookie do hub. `CMV_CHAT_TOKEN` e os segredos do webhook só em variável de ambiente do serviço (fora do git; template `.env.*.example`). Nenhum segredo em log/erro/resposta (`CmvErro` sem corpo/credencial). |
| II. Isolamento Multi-Tenant | PASS com **exceção documentada** | Identidade do motorista só da sessão → claim `motorista_cnpj`; hub resolve a entidade do token e exige grupo Movee. **Exceção**: o webhook `POST /integracoes/cmv/webhook` é rota pública fora da lista login/register/refresh — autenticada por segredo compartilhado (tempo constante, rotação), não por `authenticateToken`. Ver Complexity Tracking. |
| III. Contratos de API & Proxy de Cookies | PASS | Frontends falam só pelo proxy `/api/*` com `credentials: 'include'`. README do backend atualizado com as rotas novas na mesma entrega (SHOULD). |
| IV. Qualidade e Revisão | PASS | Branch `feature/chat-motorista`, Conventional Commits; toca upload e dado pessoal → gate `owasp-security` no plan e revisão adversarial (rito 1b) antes do PR; validação explícita do upload (magic bytes, tamanho). |
| V. Deploy Conteinerizado | PASS | Nenhum container/porta nova: worker e webhook rodam dentro do backend existente; webhook roteado pelo Traefik do backend. |

## Arquitetura

```
 App motorista ──cookie──▶ /motorista/chat/*  ─┐                         ┌──────────────┐
 (polling ?desde 10 s)                          │   lib/cmv-setores.js    │              │
                                                ├─▶ (cache 60 s,          │              │
 Hub "Chat do app" ─cookie─▶ /api/v1/hub/chat-app/*  single-flight) ───▶ │ lib/cmv-     │──▶ API do CMV
                                                │                         │ client.js    │   (doc + contrato)
                                                ├─▶ rota de envio ──────▶ │ (porta única,│
                                                │                         │  token só no │
 CMV ──HMAC─────▶ /integracoes/cmv/webhook ─────┤                         │  servidor)   │
                     │ RPC idempotente          │   lib/cmv-contato-sync  │  ou          │
                     ▼                          │   (worker 30 s, lease) ▶│ cmv-simulador│
 banco do hub: ChatConversa/ChatMensagem ──hub_notificacao_enfileirar──▶ Aviso ─▶ hub-push-worker ─▶ push
               ContaMotorista ─gatilhos─▶ ContaMotoristaCmv (fila + vínculo) ◀── worker
```

Fluxos detalhados: envio em `contracts/motorista-chat.md` (ordem dos passos), webhook em
`contracts/cmv-porta.md`, worker e fila em `data-model.md` §ContaMotoristaCmv.

### Mudança aditiva no push (research Decision 11)

- `lib/hub-push-worker.js`: `obterAvisoResumo` passa a ler `link_push`; o payload ganha `url`
  opcional (`{avisoId, titulo, corpo, url?}`), ainda ≤ 1024 bytes e sem PII.
- `frontend_motorista/app/sw.ts`: `parsePayloadAviso` aceita `url` opcional; `data.url = linkPermitido(url) ?? /avisos/<id>`.
- `frontend_motorista/lib/notificacao-link.ts`: padrão `^/chat/[A-Za-z0-9_-]{1,64}$` em `PERMITIDOS`.
- `routes/hub-avisos.js:238`: a listagem exclui `categoria=chat` (o aviso do chat não é comunicado do hub).

### Reaproveitamento (pilar D) — o que é reusado e o que é extraído

| Necessidade | Reuso | Mudança |
|---|---|---|
| Detectar imagem / responder imagem | `detectarImagem`, `enviarFoto` (`lib/campanha-dto.js:309-425`) | **extrair** para `lib/imagem.js` (teto por parâmetro); `campanha-dto` reexporta, comportamento igual |
| Contexto de rota do hub | `resolverContexto`/`rota` (11 cópias, ex. `routes/hub-campanhas.js:53-101`) | **extrair** `lib/hub-rota.js` usado pela rota nova; migrar as 11 antigas fica fora (declarado) |
| Corte grupo Movee no hub | `mesmoGrupoQue` (`routes/grupo.js:903-937`) como em `resolverContextoAvisos` | opção `exigirGrupoMovee` do helper |
| Push ao motorista | `hub_notificacao_enfileirar` + `hub-push-worker.processarAviso` | param `p_canal` (DEFAULT mantém os chamadores) + `link_push` |
| Claims de worker | `generateHubPostgrestJWT` (`lib/hub-postgrest-jwt.js:84-128`) | +2 claims (`cmvSyncWorker`, `cmvWebhook`), cada uma emitida por um único módulo |
| Lease + SKIP LOCKED | `hub_push_reivindicar`/`_registrar_resultado` (0061) | mesmo desenho na fila de canais |
| Permissão no banco | `hub_adiantamento_tem_permissao(text)` (0067) | reuso (é a checagem genérica permissão × entidade ativa) |
| Grupo Movee no banco | `hub_cnpj_do_grupo_movee(text)` (0123) | elegibilidade do canal |
| Armazenamento em disco | padrão `armazenarOriginal`/`caminhoArmazenamento` (`lib/hub-import-storage.js`) | diretório `chat/` irmão de `importacoes/` no mesmo volume |
| Rate limit por motorista | `keyGenerator` por CNPJ (`routes/motorista-campanhas.js:29-36`) | 3 limitadores novos na rota |
| Auditoria | `registrarAuditoria` (scrub de CPF por valor) | — |
| Cliente de API dos frontends | `api.ts` (app), `criarRequest` (`frontend_v2/lib/hub/api.ts`) | `lib/chat-api.ts`, `lib/hub/chat-app-api.ts` |

## Project Structure

### Documentation (this feature)

```
docs/specs/chat-motorista/
├── spec.md
├── plan.md                 # este arquivo
├── research.md             # Decisions 1–15
├── data-model.md
├── quickstart.md
└── contracts/
    ├── cmv-porta.md        # porta interna + simulador + webhook
    ├── motorista-chat.md   # rotas do app
    └── hub-chat-app.md     # rotas do hub
```

### Source Code (repository root)

```
infra/hub/migrations/
└── 0136_chat_motorista.sql                 # NOVO — tabelas, funções, gatilhos, módulo/permissão, Aviso.link_push, p_canal
infra/hub/testes/
├── hub-chat-motorista-integration.sh       # NOVO — cenários 1–9 do quickstart (banco real + simulador)
└── hub-chat-motorista-e2e-browser.sh       # NOVO — UI do app e do hub (modelo: hub-motorista-push-e2e-browser.sh / hub-campanhas-e2e-browser.sh)
infra/hub/compose.hub.test.yml              # ALTERA — env do backend: CMV_CHAT_MODO=simulador, chave HMAC de teste, evidência em /data
infra/hub/.env.hub.*.example                # ALTERA — CMV_CHAT_* e CMV_WEBHOOK_CHAVE_HMAC* (sem valor)

app_homologacao/backend/
├── lib/
│   ├── cmv-client.js                       # NOVO — porta única do CMV (FR-035/036/037)
│   ├── cmv-simulador.js                    # NOVO — simulador em memória + evidência JSONL
│   ├── cmv-setores.js                      # NOVO — cache 60 s, single-flight, stale-if-error, situacaoHorario, horarioTexto
│   ├── cmv-contato-sync.js                 # NOVO — worker da fila, garantirCanal, montarNomeContato
│   ├── chat-dto.js                         # NOVO — validação de entrada, DTOs camelCase, textos de sistema, mapa de erro RPC
│   ├── imagem.js                           # NOVO (extraído de campanha-dto.js) — detectarImagem(buf, max), enviarFoto
│   ├── hub-rota.js                         # NOVO (extraído do padrão de 11 rotas) — resolverContexto + rota
│   ├── campanha-dto.js                     # ALTERA — passa a importar de imagem.js
│   ├── hub-postgrest-jwt.js                # ALTERA — claims cmvSyncWorker / cmvWebhook
│   └── hub-push-worker.js                  # ALTERA — link_push → payload.url
├── routes/
│   ├── motorista-chat.js                   # NOVO — /motorista/chat/*
│   ├── hub-chat-app.js                     # NOVO — /api/v1/hub/chat-app/*
│   ├── cmv-webhook.js                      # NOVO — /integracoes/cmv/webhook
│   └── hub-avisos.js                       # ALTERA — listagem exclui categoria chat
├── server.js                               # ALTERA — monta as 3 rotas (webhook antes do express.json), inicia o worker no boot
├── package.json                            # ALTERA — registra os testes novos (test e test:hub:unit)
├── README.md                               # ALTERA — rotas novas (Constitution III)
└── tests/
    ├── hub-cmv-client-unit.test.js         # NOVO — classificação de erro, saneamento, timeout, guarda de produção
    ├── hub-cmv-setores-unit.test.js        # NOVO — TTL, single-flight, stale-if-error, situacaoHorario (fuso SP, viradas de dia)
    ├── hub-cmv-contato-sync-unit.test.js   # NOVO — montarNomeContato, backoff, 8 tentativas, lease, garantirCanal
    ├── hub-imagem-unit.test.js             # NOVO — magic bytes, teto, disfarce
    ├── hub-chat-dto-unit.test.js           # NOVO — validação, textos de sistema, nome "Equipe indisponível"
    ├── motorista-chat-rotas-unit.test.js   # NOVO — setor forjado, limites, FR-024 (nada gravado sem confirmação)
    ├── hub-chat-app-rotas-unit.test.js     # NOVO — permissão, grupo Movee, auditoria por setor
    └── hub-cmv-webhook-unit.test.js        # NOVO — HMAC atual/anterior, tempo constante, 400/401/200, idempotência

app_homologacao/frontend_motorista/
├── app/(app)/chat/page.tsx                 # NOVO — lista de conversas + escolher setor
├── app/(app)/chat/[setorId]/page.tsx       # NOVO — conversa (polling 10 s visível, foto, encerrado, fora de horário)
├── app/(app)/movimento/page.tsx            # ALTERA — card "Fale com a Movee" (some sem setor habilitado — FR-009)
├── app/sw.ts                               # ALTERA — url opcional no payload
├── lib/chat-api.ts (+ .test.ts)            # NOVO — chamadas e tipos
├── lib/chat-polling.ts (+ .test.ts)        # NOVO — hook de polling incremental com visibilitychange
└── lib/notificacao-link.ts (+ .test.ts)    # ALTERA — /chat/<setorId>

app_homologacao/frontend_v2/
├── app/hub/dashboard/chat_app/page.tsx     # NOVO — setores (chaves, Novo, Salvar N/Descartar, aviso "nenhum ligado") + canais
├── lib/hub/chat-app-api.ts (+ .test.ts)    # NOVO
├── lib/hub/module-nav.ts                   # ALTERA — ícone/descrição de chat_app
└── tests/e2e-hub-chat-app/                 # NOVO — specs do driver e2e (+ playwright.config.hub-chat-app.ts)
```

**Structure Decision**: tudo nos diretórios existentes, seguindo a convenção do hub (lógica pura em
`lib/`, rota fina em `routes/`, regra de dado em RPC). Não há pacote, serviço ou container novo.
Os nomes de arquivo de teste seguem a regra do verificador de órfãos (prefixo `hub-` → também no
`test:hub:unit`; `motorista-chat-rotas-unit` declarado em `HUB_SEM_PREFIXO`, como `motorista-campanhas-rotas-unit` — `scripts/checar-testes-orfaos.js:58-70`).

### Fora desta entrega (declarado)

- Adaptador **real** do CMV — FASE 10, **bloqueio humano** até o CMV entregar a API do contrato.
- Migrar `sendTextPRO`/`internal/send` de `server.js` e as 11 cópias de `resolverContexto`.
- Itens "Fora do escopo da v1" da spec.

## Convenções de Borda

| Camada | Case style | Validação | Fonte da verdade |
|--------|------------|-----------|------------------|
| DB columns (PostgreSQL) | snake_case | CHECK + RLS + RPC `SECURITY DEFINER` | `infra/hub/migrations/0136_chat_motorista.sql` |
| Retorno das RPCs | snake_case (colunas) | — | idem |
| Backend DTO / API payload | camelCase | whitelist manual em `lib/chat-dto.js` (padrão `campanha-dto.js`, sem Zod — o backend não usa) | `contracts/*.md` |
| Porta do CMV (interno) | camelCase | `lib/cmv-client.js` normaliza na entrada | `contracts/cmv-porta.md` |
| Payload real do CMV | camelCase/misto do CMV | só dentro do transporte real (envio) e do normalizador (webhook) | skill `cmv-api` + `CONTRATO-API-CMV-CLIENTE.md` |
| Frontend DTO (TS) | camelCase | tipos TS + checagem de shape nos testes com payload capturado (cenário 9) | `frontend_motorista/lib/chat-api.ts`, `frontend_v2/lib/hub/chat-app-api.ts` |
| URL path params | `setorId` opaco `^[A-Za-z0-9_-]{1,64}$`; ids numéricos | regex na rota | `contracts/*.md` |
| Push payload | camelCase `{avisoId, titulo, corpo, url?}` | `parsePayloadAviso` + `linkPermitido` | `app/sw.ts` |

**Mapper layer (DB ↔ DTO)**: `lib/chat-dto.js` (backend, snake → camel explícito por campo — reusa
`camelizar` só onde o retorno é jsonb). ORM: NÃO (PostgREST).
**Validação**: no backend, na entrada (request) por whitelist; nos frontends, por tipo + teste de
roundtrip. Sem schema compartilhado (o repo não tem pacote de tipos comum).

## Segurança — resumo para o gate

| Ameaça | Mitigação | Onde |
|---|---|---|
| Motorista escreve para setor interno | setor ∈ habilitados no momento do envio | rota de envio + cache (FR-011) |
| Personificar outro motorista | identidade só da claim `motorista_cnpj`; RPCs resolvem a conta | RPCs do app |
| Webhook forjado/replay | HMAC `X-Assinatura-Conexao` em tempo constante + chave anterior; idempotência por `cmv_mensagem_id` (`mensagem.id`) | rota + RPC |
| Oráculo de erro no webhook | 401/400 sem corpo | rota |
| CPF vazando | uma função devolve CPF, só com claim de worker; enum de erro; saneamento de mensagens do CMV; scrub da auditoria; varredura nos testes (SC-008) | 0136, worker, `cmv-client` |
| Upload malicioso | magic bytes, 5 MB no multer antes do parse, nome gerado no servidor, `nosniff`, `Cache-Control: private` | rota + `lib/imagem.js` |
| Abuso/DoS | rate limits por CNPJ/usuário/IP; single-flight no CMV; timeout de 10 s | rotas + cache + porta |
| SSRF em mídia da equipe | `baixarMidia` só pela porta (hosts de `CMV_CHAT_MIDIA_HOSTS`, `redirect: 'error'`), teto de bytes e magic bytes | `cmv-client` |
| Conteúdo da conversa em telas de terceiros | push e `Aviso` com texto genérico; listagem do hub exclui `chat` | 0136 + `hub-avisos.js` |
| Simulador em produção | guarda de boot (`NODE_ENV=production` + simulador = integração desligada) | `cmv-client` |
| Dado de outro tenant no CMV | elegibilidade grupo Movee | RPC de reivindicação |
| BOLA por `conversa_id`/`mensagem_id` (M1) | toda RPC do app confere posse pela claim, resposta igual a "não existe" | RPCs da 0136 |
| Token em texto claro (M2) | modo real só com `https://` | `cmv-client` (boot) |
| CPF/token em log de erro (M3) | log só `operacao/tipo/codigo/status/conta_id`, nunca objeto de erro HTTP | `cmv-client`, worker |
| Resposta ao motorista errado (M5) | conversa resolvida pelo `chamadoId`; `contato.externalId` (quando o CMV enviar — contrato §3) conferido contra `conta-motorista-<id>` da conversa | `hub_chat_evento_registrar` |
| Forja de resposta com chave vazada (M6) | **decisão 7 do PLANO / FR-050**, ramo HMAC (a doc oferece): HMAC-SHA256 do corpo, chave atual + anterior (FR-041), HTTPS; sem carimbo de tempo na doc → replay neutralizado pela idempotência, declarado no PR; a chave é o Token da Empresa até o CMV entregar o segredo dedicado (contrato §3) | porta (`autenticarWebhook`) |
| Token da Conexão no corpo do webhook | o corpo nunca é logado nem guardado inteiro; o normalizador copia só os campos do DTO | rota + porta |
| Pico de memória com uploads simultâneos (M7) | teto de 5 envios com imagem em voo por processo (excedente → 503 `CMV_INDISPONIVEL`, "tente de novo"); multer limita cada requisição a 5 MB | rota de envio |
| Lista de habilitados indisponível (L1) | falha ao ler `ChatSetorApp` = nenhum setor habilitado (fail-closed), nunca "todos" | `cmv-setores` |
| XSS por texto da equipe (L2) | texto e `autorNome` renderizados como texto puro (sem `dangerouslySetInnerHTML`, sem autolink em HTML) | telas do app |
| Path traversal na mídia (L3) | `midia_chave` gerada no servidor + CHECK; `path.resolve` e prefixo do diretório conferidos antes de ler/gravar | rota de envio/mídia |
| Metadados EXIF da foto (L5) | **decisão 6 do PLANO**: o app re-codifica a foto em canvas (lado maior ≤ 1600 px, JPEG, alvo ≤ 300 KB), o que descarta EXIF/localização sem dependência nova. O servidor não re-codifica (cliente adulterado pode mandar EXIF da própria foto — risco residual aceito: é a foto que o próprio motorista envia à sua equipe) | `frontend_motorista/lib/imagem-compressao.ts` |

## Adendo pós-checklist (2026-12-07) — decisões 6–11 do PLANO e lacunas técnicas fechadas

As decisões 6–11 do operador entram como requisitos (spec FR-013, FR-043–FR-050, SC-005). As 14
lacunas técnicas abertas pelo checklist (mais a T15, derivada) foram decididas pelo agente (pilares: deduplicação,
segurança, escalabilidade, performance) e são executadas em `tasks.md`:

| # | Lacuna (checklist) | Decisão técnica | Pilar |
|---|---|---|---|
| T1 | perf CHK014 — setor desligado vale em todas as instâncias? | `hub_chat_envio_iniciar` confere `ChatSetorApp.habilitado` **no banco** a cada envio (mesma ida ao banco que já existia — substitui `hub_chat_conversa_preparar`); o cache de 60 s só decide existência no CMV e o que a lista mostra | S, P |
| T2 | perf CHK004 — SC-005 vs lote | coluna `prioridade` em `ContaMotoristaCmv` (gatilho = 1, carga inicial = 0); a reivindicação ordena por `prioridade DESC, proxima_tentativa_em`; o ciclo encadeia lotes enquanto houver pendente (sem esperar 30 s). SC-005 reescrito: contas novas ≤ 5 min mesmo durante a carga; lote > 300 contas segue 1 conta/s | E |
| T3 | perf CHK005 — latência do primeiro envio sem canal | orçamento total de 25 s por envio (`garantirCanal` ≤ 5 s de espera + chamadas de 10 s); estourado antes de enviar → 503 `CMV_INDISPONIVEL` sem nada enviado; app com timeout de 30 s e estado "Enviando…" | P |
| T4 | API CHK008 — reenvio por timeout duplica no CMV | chave de idempotência por rascunho (`chave` uuid) + tabela `ChatEnvio` (`enviando`/`confirmado`/`incerto`); chave confirmada devolve a mensagem gravada sem chamar o CMV; `enviando` < 30 s → 409 `ENVIO_EM_ANDAMENTO`; `incerto` (timeout) permite reenvio passando `chaveIdempotencia` ao CMV (contrato §1, 24 h — aguarda entrega do CMV; até lá só o simulador deduplica) | S, D |
| T5 | API CHK007 — CMV confirmou e a gravação falhou | 2 novas tentativas (250 ms, 1 s); persistindo, 503 `GRAVACAO_PENDENTE` e a confirmação fica num mapa em memória (≤ 1.000 chaves, 10 min) para o reenvio na mesma instância gravar sem chamar o CMV. `ponytail:` teto — reenvio em outra instância volta a chamar o CMV | S |
| T6 | perf CHK018 — tempo do webhook com mídia | `baixarMidia` inline com tempo limite próprio de 4 s (`CMV_WEBHOOK_MIDIA_TIMEOUT_MS`); falha → 503 sem gravar; o aviso é recuperado pela listagem de entregas (FR-052, tarefa 10.4) e a gravação é idempotente. A doc não informa política de reentrega automática | P |
| T7 | sec CHK021 — limite em `GET /midia/:id` | limitador próprio de 240/min por CNPJ (uma conversa com várias fotos carrega em rajada) | S |
| T8 | sec CHK006 — conta desativada | `hub_chat_evento_registrar` grava a mensagem, mas só chama `hub_notificacao_enfileirar` se `"ContaMotorista".ativo` (FR-049) | S |
| T9 | reuso CHK012 — dono do mapa código→texto | `frontend_motorista/lib/chat-api.ts` exporta `mensagemErroChat(erro)` — único dono, padrão `lib/erros-adiantamento.ts`; as telas não escrevem texto de erro | D |
| T10 | UX CHK007 — vazio/carregando | `Skeleton` existente (`components/ui/skeleton.tsx`) com `aria-busy`; vazio: "Você ainda não conversou com nenhuma equipe. Escolha uma abaixo para começar."; erro: "Não foi possível carregar suas conversas." + "Tentar de novo" | UX |
| T11 | UX CHK008 — abrir pelo push conversa de setor desligado/apagado | `GET …/mensagens` passa a devolver `setorNome`, `setorCor`, `podeEnviar` (a conversa abre direto pelo link sem passar pela lista); `podeEnviar=false` troca o campo de escrita pelo aviso "Essa equipe não atende mais pelo app." | UX, D |
| T12 | UX CHK011 — termo ambíguo | "tela **Chat do app no hub**" em FR-004/FR-033 | — |
| T13 | UX CHK012 — onde a informação já aparece | ver subseção abaixo | D |
| T14 | UX CHK014 — acessibilidade | FR-046 (WCAG 2.1 AA): `role="log"` + `aria-live="polite"` na lista de mensagens, `aria-label` em "Anexar foto"/"Enviar mensagem", nome do setor sempre em texto (cor nunca sozinha), área tocável ≥ 44×44 px, contraste 4,5:1; conferido pelo detector impeccable e pelo E2E | UX |
| T15 | (derivada da T8) — título do push | título fixo "Nova resposta no chat" e corpo "Toque para ver a mensagem.": o `Aviso` nasce dentro da RPC do webhook, que não conhece o nome do setor (vive no CMV); passar o nome exigiria uma ida extra ao banco ou ao cache antes da RPC. Ao tocar, o app abre a conversa do setor certo pelo `link_push` | P, D |

Decisões do operador viradas em desenho:

- **Fotos (6)**: compressão no app (`lib/imagem-compressao.ts`: `createImageBitmap` + canvas, lado
  maior ≤ 1600 px, JPEG qualidade 0,82 → 0,5 em passos de 0,08 até ≤ 300 KB). Servidor: 5 MB por foto
  (inalterado) e teto total `CMV_CHAT_MIDIA_TETO_BYTES` (padrão 2 GB), contado por uma linha única
  `ChatMidiaUso` mantida por gatilho em `ChatMensagem.midia_bytes` — sem varrer o disco. Arquivo
  gravado **antes** da chamada ao CMV e apagado se o envio falhar.
- **Webhook (7)**: FR-050 — `autenticarWebhook` aceita os dois modos; o modo vem da doc (tarefa 10.1).
- **Cliente antigo (8)**: fora desta entrega (inalterado).
- **Monitoração (9)**: `GET /api/v1/hub/chat-app/canais` ganha `pedidoMaisAntigoEm`, `webhookUltimoEm`,
  `midiaUsoBytes`, `midiaTetoBytes`; `lib/cmv-alerta.js` avalia os 3 motivos do FR-047 no ciclo do
  worker (só a instância com o lease) e envia por **`lib/resend-email.js`** — o caminho de e-mail que o
  backend já usa em produção (HTTPS; o próprio arquivo registra por que não SMTP). Reusar evita
  dependência nova (`nodemailer` só existe no pacote do robô). Destinatário em `CMV_ALERTA_EMAIL`
  (configuração do serviço; ausente = só log). Um e-mail por motivo a cada 6 h, carimbo em
  `CmvSyncControle`.
- **Acessibilidade (10)**: FR-046.
- **Conexão do CMV (11)**: tarefa 10.1, bloqueada pela documentação.

### Onde a informação já aparece hoje (regra "Propor UI nova" do CLAUDE.md)

| Informação nova | Onde algo parecido já aparece | Decisão |
|---|---|---|
| Não lidas do chat | selo de "Notificações" na barra inferior (`components/bottom-nav.tsx`, conta `NotificacaoMotorista`) e `NotificacoesCard` na home (`app/(app)/movimento/page.tsx`) | o canal `chat` **não** grava `NotificacaoMotorista` (Decision 11), então não há dupla contagem; o número de não lidas do chat aparece **só** no card "Fale com a Movee" da home e por conversa na lista. A barra inferior não ganha item (continua com 4) |
| Resposta da equipe como aviso | tela "Avisos" do hub (`frontend_v2/app/hub/dashboard/avisos`) lista `Aviso` | listagem exclui `categoria=chat` (conteúdo da conversa não vaza para lá) |
| Situação de horário do setor | nenhum lugar do app/hub mostra horário do CMV hoje | rótulo único montado no servidor (FR-007), mesmo texto no app e no hub |
| Contagens de canais | nenhuma tela mostra contato do CMV hoje | só na tela Chat do app no hub |

Vocabulário: "Fale com a Movee" (entrada), "equipe" (setor visto pelo motorista), "não lidas"
(mesma palavra do `aria-label` do selo existente: "N notificações não lidas").

### Arquivos acrescentados ao Project Structure por este adendo

`frontend_motorista/lib/imagem-compressao.ts` (+ `.test.ts`); `backend/lib/cmv-alerta.js` (+
`tests/hub-cmv-alerta-unit.test.js`); `infra/hub/testes/hub-chat-motorista-db.sh`; tabelas `ChatEnvio`
e `ChatMidiaUso` e colunas `ContaMotoristaCmv.prioridade`, `ChatMensagem.midia_bytes`,
`CmvSyncControle.webhook_ultimo_em`/`alerta_*` na mesma 0136 (data-model.md).

## Paradas do operador (rito de produção — fora da execução autônoma)

1. Obter do CMV a entrega da API do lado do cliente (`CONTRATO-API-CMV-CLIENTE.md`) — destrava a FASE 10.
2. Criar a conexão de Chat Externo "App Motorista" e o Webhook da Conexão (aba Integrações); gerar o
   Token da Empresa (chave do HMAC) ou o segredo dedicado quando o CMV entregar; definir
   `CMV_CHAT_BASE_URL`, `CMV_CHAT_TOKEN`, `CMV_WEBHOOK_CHAVE_HMAC`, `CMV_ALERTA_EMAIL` e (opcional)
   `CMV_CHAT_MIDIA_TETO_BYTES`/`CMV_CHAT_MIDIA_HOSTS` na configuração do serviço.
3. Confirmar o ponto de montagem do volume `envio_massa_hub_uploads` no serviço de produção
   (o chat grava em `<uploads>/chat/`).
4. Aplicar a 0136 no banco do hub de produção e habilitar o módulo `chat_app` em `ModuloEntidade`
   para a entidade 6.
5. Deploy (5 gates, rollback anotado) e disparo da carga inicial
   (`SELECT hub_cmv_contato_carga_inicial();`).

## Complexity Tracking

| Violação | Por Que Necessário | Alternativa Simples Rejeitada Porque |
|----------|-------------------|--------------------------------------|
| Princípio II — rota pública além de login/register/refresh (`POST /integracoes/cmv/webhook`) | FR-018 (aprovado pelo operador): o CMV só avisa respostas por webhook e não tem como apresentar JWT de usuário do hub. A rota é autenticada pela assinatura HMAC documentada do Webhook da Conexão, com chave anterior aceita e comparação em tempo constante; não devolve dado de negócio, só grava eventos idempotentes. Exceção registrada no PR (Governance). | Polling do backend no CMV (listagem de entregas como único canal): dobraria a latência (SC-002) e a carga no CMV; a listagem fica só para recuperar avisos perdidos (FR-052). |

## Re-check da constitution após o design

Re-checado após data-model e contratos: nenhuma camada, serviço ou dependência nova; as duas
extrações (`lib/imagem.js`, `lib/hub-rota.js`) **reduzem** duplicação; o único desvio continua sendo a
exceção documentada do webhook (Princípio II). Princípios MUST: PASS.
