# Implementation Plan: chat-motorista (Chat Externo nativo + CSS)

**Spec**: [spec.md](spec.md) · **Fatos/decisões**: [research.md](research.md) · **Banco**: [data-model.md](data-model.md) · **Contratos**: [contracts/](contracts/) · **Execução**: [tasks.md](tasks.md)

Reescrito na onda 008 (decisões 13–17). O plano anterior (porta + simulador + tela de conversa +
API do lado do cliente) está no git até `36718ac`. `checklists/` avaliou o escopo anterior e fica como
histórico.

## Desenho

```
App motorista ── card "Fale com a Movee" ──(nova aba)──▶ página Chat Externo do CMV (CSS colado: infra/cmv/…css)
                                                              │ atendente responde
                                                              ▼
CMV ── Webhook da Conexão (X-Assinatura-Conexao) ──▶ proxy frontend_v2 ──▶ POST /api/v1/integracoes/cmv/webhook
                                                                             │ HMAC → eventoId → telefone → conta
                                                                             ▼
                                                     hub_cmv_webhook_registrar ──▶ hub_notificacao_enfileirar (push existente)

Hub "Chat do app" ── GET/PUT /api/v1/hub/chat-app ──▶ GET /api/company/queues · POST /api/whatsapp/update

ContaMotorista / EntregadorDocumento / Entregador ──gatilhos──▶ ContaMotoristaCmv (outbox)
        ──worker único (lease, 1 conta/s)──▶ GET contacts/single → POST contact/update | POST contacts
```

## Módulos (backend `app_homologacao/backend`)

| Arquivo | Responsabilidade | Novo/reuso |
|---|---|---|
| `lib/cmv-client.js` | as 5 chamadas de `contracts/cmv-api.md`, `CmvErro`, `extrairLista`/`extrairId`, `montarNomeContato`, `variantesTelefoneBR`, `assinaturaConfere` | novo |
| `lib/cmv-contato-sync.js` | worker: tick 30 s, lease de ciclo, lote ≤ 50, 1 conta/s, expurgo, alertas | novo |
| `routes/cmv-webhook.js` | `contracts/cmv-webhook.md` | novo |
| `routes/hub-chat-app.js` | `contracts/hub-chat-app.md`, via `criarRota` | novo; reusa `lib/hub-rota.js` (FASE 1) |
| `lib/hub-postgrest-jwt.js` | claims `cmvSyncWorker`/`cmvWebhook` | **já feito** (FASE 1) |
| `lib/resend-email.js`, `lib/hub-auditoria.js`, `hub_notificacao_enfileirar` | e-mail, auditoria, push | reuso sem mudança |

Sem cache de setores (só a tela de admin lê), sem simulador (testes com `fetch`/`https.request`
injetados), sem rota nova no app motorista.

## Frontends

- `frontend_motorista`: componente `components/card-fale-com-a-movee.tsx` na home (`app/(app)/movimento/page.tsx`), visual do protótipo (card branco, ícone em tile azul `--primary`, título 16/800, subtítulo `--muted-foreground`), `<a target="_blank" rel="noopener noreferrer">`, área de toque ≥ 44 px, foco visível. Lê `process.env.NEXT_PUBLIC_CHAT_EXTERNO_URL` (inlinado no build — a prova de bundle do rito 8 procura essa URL).
- `frontend_v2`: `lib/hub/chat-app-api.ts` + `app/hub/dashboard/chat_app/page.tsx` + item de navegação do módulo `chat_app` (padrão das telas do hub; `Select`/`Switch` do Base UI).

## CSS do Chat Externo (`infra/cmv/chat-externo-app-motorista.css`)

Mapa protótipo → âncora (todas em `CSS/12-chat-externo.md`; prefixo obrigatório
`.custom-css-chat-app[data-canal-estado] `):

| Protótipo (`Main.dc.html`, tela de conversa) | Âncora | Valores do app (`frontend_motorista/app/globals.css`, tema claro) |
|---|---|---|
| fundo creme, fonte | `.custom-css-chat-app[data-canal-estado]` (o próprio root, sem espaço) | `background:#f9f2e8; color:#0f1849; font-family:'Plus Jakarta Sans',system-ui,sans-serif` |
| topo branco com borda | `.custom-css-chat-header` | `background:rgba(255,255,255,.96); border-bottom:1px solid #e7ddcd` |
| título / status | `.custom-css-chat-title` / `.custom-css-chat-subtitle` | 16px/800 · 12px/700 `#5a6a87` |
| avatar do topo | `.custom-css-chat-avatar` | `border-radius:12px` |
| balão do atendente | `.custom-css-chat-row[data-autor="atendente"] .custom-css-chat-bubble` | `background:#fff; border:1px solid #e7ddcd; border-radius:18px 18px 18px 6px; font-size:15px; line-height:1.42` |
| balão do motorista | `.custom-css-chat-row[data-autor="contato"] .custom-css-chat-bubble` | `background:#2c67ea; color:#fff; border-radius:18px 18px 6px 18px` |
| hora | `.custom-css-chat-meta` | `font-size:11.5px` (no balão azul, cor `rgba(255,255,255,.8)`) |
| divisor de data | `.custom-css-chat-date-divider` | pílula `background:#efe6d6; color:#5a6a87; border-radius:999px; font-size:12px; font-weight:700` |
| faixa encerrado/bloqueada | `.custom-css-chat-canal-encerrado`, `.custom-css-chat-canal-bloqueada`, `.custom-css-chat-banner` | cartão `background:#fff; border:1px solid #e7ddcd; border-radius:16px; color:#0f1849` |
| barra de digitação | `.custom-css-chat-composer` | `background:#fff; border-top:1px solid #e7ddcd` |
| campo | `.custom-css-chat-input-wrap` (fundo lê `--wa-input`) | `background:#f9f2e8; border:1px solid #e7ddcd; border-radius:22px` |
| enviar / anexar / emoji | `.custom-css-chat-send` / `.custom-css-chat-attach-btn`, `.custom-css-chat-emoji-btn` | `background:#2c67ea; color:#fff; border-radius:999px; min-width:44px; min-height:44px` / `color:#0f1849` |
| lista (computador) | `.custom-css-chat-sidebar`, `.custom-css-chat-list-item`, `.custom-css-chat-list-badge`, `.custom-css-chat-list-unread` | itens `background:#fff; border-radius:16px`; selo `#efe6d6`; contador `#2c67ea` |
| nova conversa | `.custom-css-chat-canal-nova-conversa` | botão contorno `#2c67ea` |
| entrada `e=` | `.custom-css-chat-entrada`, `-continuar`, `-comecar-nova`, `-telefone`, `-nome`, `-consentimento`, `-enviar` | cartão `#fff`, raio 18px; botão Entrar `#2c67ea`, `min-height:54px; border-radius:16px; font-weight:800`; `[aria-invalid="true"]` borda `#e5484d` |
| carregando | `.custom-css-chat-loading`, `-bar` | fundo `#f9f2e8`; barra `#2c67ea` |

Regras: marcadores `/* CMV-INICIO app-motorista: <bloco> */ … /* CMV-FIM */` por bloco; fundo e texto
na mesma regra (tema escuro não documentado — F4); `!important` só se a conferência visual (parada P4)
mostrar que não venceu; nenhum `.Mui*`/`.jss*`; sem `out`/`in` (F5). Cabeçalho do arquivo: onde colar
(F1), versão do catálogo (WS-30.388.0), como desfazer (apagar entre marcadores), o que não foi testado.

## D1 — link do push (dec-051)

O push grava `NotificacaoMotorista.link='/chat'` (allowlist em 3 camadas: CHECK da 0136, `linkPermitidoOuNulo`, `notificacao-link.ts`); o app tem `app/(app)/chat/page.tsx`, que redireciona ao Chat Externo (`lib/chat-externo.ts`) ou mostra estado vazio com link para `/movimento`. **Ponto aberto:** o `sw.ts` abre sempre `/avisos/<id>` e o worker de push não envia `link` no payload; o toque na notificação do SO só chega a `/chat` se o `sw.ts` passar a honrar um `url` do payload (DECISAO-PENDENTE).

## Segurança (guardas com controle negativo — tasks FASE 8)

| ID | Onde | O que derruba se removida |
|---|---|---|
| `G-WEBHOOK-AUTH` | `routes/cmv-webhook.js` | aviso com assinatura errada gravaria/pushia |
| `G-WEBHOOK-CLAIM` | `hub_cmv_webhook_registrar` | qualquer `authenticated` dispararia push |
| `G-IDEMP-WEBHOOK` | idem | aviso repetido = push repetido |
| `G-CPF-CLAIM` | `hub_cmv_contato_reivindicar` | CPF sairia para qualquer `authenticated` |
| `G-GRUPO` | idem | conta fora do grupo Movee iria ao CMV |
| `G-SETOR` | `routes/hub-chat-app.js` | id forjado iria à conexão |
| `G-HTTPS` | `lib/cmv-client.js` | token iria em texto claro |

Mais: CPF/telefone/token nunca em log (varredura); corpo do webhook não guardado; `REVOKE` em toda
tabela nova; Bearer só no servidor.

## Escalabilidade e performance

Worker único por lease (várias réplicas → uma processa); `FOR UPDATE SKIP LOCKED`; 1 conta/s
(carga inicial de ~2 mil contas ≈ 35 min, prioridade 0 atrás de cadastros novos); webhook = 1 RPC
por aviso, PK de dedupe; push reaproveita a varredura de 60 s existente; tela do hub = 1 chamada ao
CMV por abertura.

## FASE 1 já executada (commit `f5780ad`)

| Item | Destino | Por quê |
|---|---|---|
| `lib/hub-rota.js` + teste | **mantém** | consumidor: `routes/hub-chat-app.js` |
| claims `hub_cmv_sync_worker` / `hub_cmv_webhook` | **mantém** | worker e webhook |
| `lib/imagem.js` + teste + reexport em `campanha-dto.js` | **reverte** (task 1.1) | o consumidor (upload de foto) saiu; sobraria indireção com um chamador |
| `EV/baseline.md` | mantém | gates comparam com ele |

## Paradas do operador (rito de produção)

P1 criar a conexão Chat Externo "App Motorista" (token da conexão, página de entrada, sem "Prefiro não
informar meu telefone"); P2 cadastrar o webhook da conexão e gerar o Token da Empresa; P3 configurar
`CMV_*` no serviço e conferir a 1ª resposta real de setores/contato (L3, L5); P4 colar o CSS e conferir
no Inspecionar (L6/D4); P5 migration 0136 + deploy pelos 5 gates; P6 disparar a carga inicial;
P7 opcional — campo `iframe` da conexão (F8) apontando para a ficha do motorista no hub (bônus, fora das
tasks: exige rota de ficha por telefone que hoje não existe).
