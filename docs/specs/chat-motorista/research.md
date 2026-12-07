# Research — chat-motorista (escopo Chat Externo nativo, 2026-12-07)

Reescrito na onda 008 para as decisões 13–17 do [PLANO](../../plans/chat-motorista/PLANO.md). A versão
anterior (tela própria de conversa, porta com simulador, API do lado do cliente) está no histórico do git
(commit `36718ac` e anteriores).

## 1. Fatos do CMV (fonte: só documentação oficial)

Caminhos relativos a `/root/.claude/plugins/marketplaces/chatmasterveloz/skills/`:
`API/` = `cmv-api/references/docs/`, `CSS/` = `cmv-painel-css-js/references/docs/` (catálogo WS-30.388.0).

| # | Fato | Artigo |
|---|---|---|
| F1 | A página do Chat Externo tem campo próprio: **CSS do Chat Externo (Modo Alternativo)**, em Configurações › Empresas › editar a empresa › aba Configurações. O CSS do painel não chega nela. | `CSS/12-chat-externo.md`, `CSS/01-fundamentos.md` (tabela de campos) |
| F2 | `data-canal-estado` existe em `.custom-css-chat-app` **só na página do canal Chat Externo (link com `h=`)**; sem ele é a página do Modo Alternativo. Valores: `aberto` · `encerrado` · `avaliacao` · `bloqueada`. | `CSS/12-chat-externo.md` §`data-canal-estado` |
| F3 | Link de entrada `e=`: cartão `.custom-css-chat-entrada` (`data-etapa` = `formulario`·`pergunta`), "dentro dessa tela" (`.custom-css-chat-screen`, "sobre as duas colunas"); campos país, telefone, nome (se a conexão pede), "Prefiro não informar meu telefone" (só se a conexão deixa), consentimento (se a conexão tem texto). | `CSS/12-chat-externo.md` |
| F4 | Não há campo de JS nem tema escuro documentados para essa página. | `cmv-painel-css-js/SKILL.md` (Armadilhas: "Chat Externo é outra página") |
| F5 | Autor da mensagem: `data-autor` = `contato`·`atendente` em `.custom-css-chat-row`; as classes `out`/`in` da página são invertidas — não usar. | `CSS/12-chat-externo.md` |
| F6 | Setores: `GET /api/company/queues`, Bearer. **Formato da resposta não documentado.** | `API/api/api-listar-setores-da-empresa.md` |
| F7 | Atualizar conexão: `POST /api/whatsapp/update`. Só o que vier no corpo muda. `queueIds` **substitui a lista inteira**. `greetingMessage` é **obrigatória com 2 ou mais Setores**. Com o token de uma conexão e sem `whatsappId`, edita a **própria** conexão. A resposta "diz o que foi de fato alterado" e lista campos ignorados — **formato não documentado**. | `API/api/api-atualizar-conexao.md` |
| F8 | Campo `iframe` da conexão = "endereço do painel do contato"; `expandDrawer`, `iframeFirst`. | idem |
| F9 | Criar contato: `POST /api/contacts` com `name`, `number` (ddi ddd número, só dígitos), `cpfcnpj`, …. **Resposta não documentada.** | `API/api/api-criar-contato.md` |
| F10 | Atualizar contato: `POST /api/contact/update` pelo `id`; campo não enviado fica como está. | `API/api/api-atualizar-contato.md` |
| F11 | Obter contato: `GET /api/contacts/single` com **payload JSON** `{"number": "..."}` (a doc põe corpo num GET). **Resposta não documentada.** | `API/api/api-obter-um-contato.md` |
| F12 | Webhook da Conexão: POST JSON no endereço do campo **Webhook** (Conexões › editar › aba Integrações). Avisa mensagem recebida e **enviada**. `fromMe` = direção (`true` = enviada daqui). `mensagem` é **objeto** no aviso que grava a mensagem e **lista** no `start`. `mensagem.userId` preenchido = atendente pela tela. `sender` = número do cliente, sempre. `eventoId` = descartar repetido. `origemDoEvento` (`painel`, `sistema`, `chatbot`, `api`…). O corpo traz o **token da conexão** (`token_origin`, `connection_token`, `ticketData.whatsapp.token`) — não registrar em log. | `API/api/webhooks-da-conexao.md` |
| F13 | "Com o Token da Empresa gerado, cada aviso leva o cabeçalho `X-Assinatura-Conexao`: `sha256=` e o HMAC-SHA256 do corpo, com o Token da Empresa como chave." | `API/api/api-listar-entregas-do-webhook-da-conexao.md` |
| F14 | Existe um Token da Empresa por vez; gerar ou revogar derruba o anterior **na hora**; ele vale pela empresa inteira. | `API/recursos/token-da-empresa-em-configuracoes.md` |
| F15 | Token da conexão: cadastrado à mão no campo Token da conexão, único por conexão. | `API/recursos/token-da-conexao.md` |
| F16 | Criar ticket por API numa conexão de Chat Externo → `400 ERR_CHAT_EXTERNO_SO_PELA_PAGINA`. | `API/api/api-criar-ticket.md` |

### O que a documentação NÃO diz (declarado, não suposto)

| # | Lacuna | Como o plano lida |
|---|---|---|
| L1 | Se a página do Chat Externo pode ser aberta **dentro de um iframe/webview**. O único artigo de iframe (`API/recursos/incorporar-atendimento-em-outro-sistema.md`) trata da tela do **operador** (`/embed/ticket`), não da página do cliente. | O app abre o link em **nova aba/janela** (`target="_blank"`, `rel="noopener noreferrer"`). |
| L2 | Se o link `e=` aceita telefone/nome pré-preenchidos por parâmetro. | Sem pré-preenchimento; o motorista digita o telefone. |
| L3 | Se a entrada da página casa o telefone digitado com o **contato já existente**. `contacts/single` busca por número, o que sugere o número como chave — inferência, não fato. | Conferido no teste do operador (parada P3); se não casar, a equipe vê um contato novo sem nome/CPF e o push continua funcionando (o vínculo do push é pelo `sender`, não pelo contato). |
| L4 | Qual `acao` grava a mensagem no canal Chat Externo (a doc nomeia `from_internal` = Oficial e `fila-data` = QR Code). | O filtro do push não depende de `acao`: `fromMe === true` + `mensagem` objeto + `mensagem.userId` preenchido. |
| L5 | Formato das respostas de F6, F7, F9, F11. | Leitura tolerante (`lib/cmv-client.js` → `extrairLista`/`extrairId`), teste de contrato com fixtures sintéticas, e gravação da 1ª resposta real (só ids/nomes de setor, nunca token) na parada P3. |
| L6 | Se `data-canal-estado` está presente na tela de entrada `e=` e se `.custom-css-chat-screen` fica dentro de `.custom-css-chat-app`. | O CSS obedece à regra do operador (todo seletor começa por `.custom-css-chat-app[data-canal-estado]`); se a entrada não herdar, ela fica no visual padrão — conferir no Inspecionar na parada P4 (**DECISAO-PENDENTE D4**). |
| L7 | Onde se liga/desliga "pedir o nome" e "Prefiro não informar meu telefone" na conexão. | Parada P1: o operador desliga "sem telefone" (sem telefone não há vínculo nem push). |

## 2. Decisões técnicas (o agente decide; produto fica no PLANO)

| # | Decisão | Por quê (pilares) | Alternativa rejeitada |
|---|---|---|---|
| R1 | Sem tela de conversa, sem mensagens no hub, sem cache de setores. | Menos código; a conversa vive no CMV. Setores só são lidos pela tela do hub (tráfego de admin), cache seria YAGNI. | Cache 60 s single-flight (era para o app). |
| R2 | **Outbox no banco** (gatilhos) + **worker único** com lease, como no plano anterior. | 7 caminhos de cadastro (2 JS, 5 SQL) criam `ContaMotorista`; o gatilho cobre todos sem tocar neles (dedup). | Chamar o CMV no código de cadastro (7 lugares). |
| R3 | Sincronizar contato = `contacts/single` pelo telefone → `contact/update` se achou id, senão `POST /api/contacts`. | Idempotente: o motorista pode já ser contato (canal WhatsApp da empresa); evita duplicata. | Só `POST` (duplicaria contato existente). |
| R4 | `GET` com corpo (F11) por `https.request` (o `fetch` do Node recusa corpo em GET). | Seguir a doc literal; sem dependência nova. | Inventar `?number=` (não documentado). |
| R5 | Sem id extraível da resposta → linha vai a `erro` com `CONTATO_SEM_ID` após `POST`, nunca re-POST cego. | Não criar duplicata por tentativa. | Re-tentar criação. |
| R6 | Webhook: HMAC conferido **antes** de `JSON.parse`, com `crypto.timingSafeEqual`; chave = Token da Empresa em `CMV_EMPRESA_TOKEN`; uma chave só (F14: não há janela com duas). | Segurança; custódia aceita (decisão 16). | Segredo fixo na URL. |
| R7 | Push só para `fromMe === true` com `mensagem` objeto e `mensagem.userId` preenchido (atendente pela tela). | L4; exclui saudação/robô/sistema e o `start`. | Filtrar por `acao`. |
| R8 | Vínculo do push: `sender` → `ContaMotorista.telefone` ativa e do grupo Movee, comparando as duas formas do celular BR (com e sem o 9 após o DDD). Exatamente 1 conta → push; 0 ou >1 → sem push, contado no painel. | Não avisar a pessoa errada. (**DECISAO-PENDENTE D3** sobre o >1.) | Avisar todas as contas do telefone. |
| R9 | Dedupe por `eventoId` (`CmvWebhookEvento`, PK, expurgo 7 dias) **e** cooldown de 2 min por conta. | F12; rajada de mensagens do atendente vira 1 push. | Push por mensagem. |
| R10 | Push pela função existente `hub_notificacao_enfileirar` (categoria `sistema`, `link='/chat'`, D1 dec-051); a lista de notificações do app navega a `/chat`, que redireciona ao Chat Externo. | Allowlist de link ganha `/chat` nas 3 camadas (CHECK da 0136, `linkPermitidoOuNulo`, `notificacao-link.ts`). O toque no push do SO ainda abre `/avisos/<id>` (o `sw.ts` ignora o link; ponto aberto). | Deep link direto para o chat (mexe em `sw.ts`, worker de push e 3 allowlists). |
| R11 | Hub é a autoridade dos setores da conexão: grava `ChatAppConfig` (setor_ids + saudação) **depois** do `200` do CMV; a saudação é obrigatória na tela sempre (simples; cobre a regra de 2+ setores — F7). | Não há leitura documentada dos setores atuais da conexão sem trazer tokens (`whatsapp-status` devolve tokens — evitado). | Ler a conexão por `whatsapp-status`. |
| R12 | Chamadas à API com o **token da conexão** App Motorista (`CMV_CHAT_TOKEN`); o Token da Empresa só confere a assinatura. | Menor privilégio (F14: o da empresa fala por qualquer conexão). | Token da Empresa para tudo. |
| R13 | Link do chat no app por `NEXT_PUBLIC_CHAT_EXTERNO_URL` (build); card escondido se vazio ou sem `https://`. | Não é segredo; zero rota nova. | Rota no backend para servir o link. |
| R14 | CSS em `infra/cmv/chat-externo-app-motorista.css`, conferido por `conferir_seletores.py`. | Configuração colada em produção = infra versionada, não doc. | `docs/plans/…` |
| R15 | FASE 1 já feita: manter `lib/hub-rota.js` (consumidor: `routes/hub-chat-app.js`) e as claims `hub_cmv_sync_worker`/`hub_cmv_webhook`; **reverter** `lib/imagem.js` (o único consumidor novo, upload de foto, saiu do escopo; sobraria indireção com um chamador). | Menos código. | Manter a extração sem consumidor. |
