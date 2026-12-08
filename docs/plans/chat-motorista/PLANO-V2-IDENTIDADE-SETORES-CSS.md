# Chat do motorista — plano V2: identidade, setores separados e CSS

Status: **proposta de planejamento (2026-12-08), nada implementado.** Substitui, quando aprovado, as
decisões 13–15 do [`PLANO.md`](PLANO.md) e reduz o pedido de [`ENTRADA-AUTENTICADA-CMV.md`](ENTRADA-AUTENTICADA-CMV.md).

Pedido do operador (teste de 2026-12-08, depois do PR #356): (1) corrigir o CSS de forma definitiva;
(2) o motorista já entra identificado, mesmo sem telefone; (3) setores separados **numa conexão só**,
com pivô entre eles e histórico separado por setor; (4) gestão das conversas organizada.

Legenda: **[M]** medido nesta data · **[D]** documentação oficial (skill `cmv-*`, artigo citado) ·
**[H]** hipótese, a validar no spike da Onda 0.

---

## 1. O que foi medido

### 1.1 O teste de hoje (MCP `atendimento`, conexão 161, leitura)

| Ticket | Protocolo | Aberto | Setor | Situação | O que houve |
|---|---|---|---|---|---|
| 175887 | 1663748 | 16:04 | Financeiro | Em atendimento | "Ola" → menu de saudação → "Financeiro" → equipe respondeu |
| 175888 | 1663755 | 16:09 | Operacional | Em atendimento | entrada nova → menu → "Operacional"; a equipe respondeu 4× (16:14–16:18) |
| 175889 | 1663756 | 16:10 | Financeiro | Em atendimento | terceira entrada → menu → "Financeiro" (**duplicata** do 175887) |

- **[M]** Mesmo contato ("Paulo Sudre Chat Master", 5511967296849), **três tickets abertos ao mesmo
  tempo na mesma conexão**, dois no mesmo setor. A conexão tem os setores Financeiro (6) e
  Operacional (9) e a saudação com menu.
- **[M]** Os tickets encerrados da conexão aparecem com **setor vazio** na listagem (175815, 175821,
  175876…): ao encerrar, o setor sai do ticket.
- **[M]** A página guarda **uma única conversa por navegador**: `localStorage`
  `chatext_conversa_<e>|<api>` = `{c, h, em, api}`, por 24 h (código da página). Com três conversas
  abertas, o card só volta para a última; as respostas da equipe nas outras duas (as 4 do
  Operacional) ficam inalcançáveis. **Esta é a causa de "a gestão das conversas não está ok".**
- **[D]** É o comportamento de desenho: "Cada entrada por um navegador novo abre um atendimento
  novo" (Central de Ajuda, *Chat Externo*); a lista lateral é só leitura, "a única com campo de
  digitação" é a conversa do link (catálogo CSS `12-chat-externo.md`, `data-atual`).

### 1.2 A página do Chat Externo (navegador, DOM/CSSOM/JS servido, WS-30.388.0)

- **[M]** Parâmetros de URL lidos pela página: **só `c`, `t`, `h`, `e`, `api`, `lang`**. Não existe
  pré-preenchimento de nome/telefone, token de identidade nem `externalId`.
- **[M]** Entrar = `POST {api}/external-chat-entrada/{e}/conversa` com
  `{ddi, telefone, semTelefone, nome, aceite, website}` (`website` é isca anti-robô) → `{success, c, h}`;
  a página vai para `?c=<empresa>&h=<hash de 32>`. Rota **pública, sem autenticação**, com limitador
  por origem (`429` → "entradaOcupada").
- **[M]** O link `?c=&h=` é o **endereço durável da conversa**: `GET {api}/external-chat-canal/{c}/{h}/config`
  devolve `ticketId`, `status`, `closed`, `contactName`, `bloqueada`, `entrada`, `chatCss`. O código
  trata "o `ticketId` mudou no mesmo hash" (retomada). O ticket **já existe na entrada, antes da
  primeira mensagem** (conversa 175876 "Sem mensagens" tem `ticketId`).
- **[M]** Quem tem o `h` tem a conversa (credencial ao portador). Sem senha no canal.

### 1.3 CSS — causa raiz

- **[M]** O CSS **é injetado nas duas páginas** (entrada `e=` e conversa `h=`): vem em `chatCss` do
  `/config` de cada uma e entra num `<style id="custom-css-chat">` no fim do `<head>`
  (`aplicaCssDaEmpresa`). Carregado hoje: 28 regras, 5.588 caracteres = a versão do PR #356.
- **[M]** **Toda regra que casa, vence** (conferido propriedade a propriedade com `getComputedStyle`;
  balões conferidos com linha sintética `data-autor`): topo, título, composer, campo, faixas, lista,
  cartão de entrada, fundo da entrada.
- **[M]** O defeito é de **cobertura**, não de injeção. Continuam no tema padrão (verde/WhatsApp):

| Superfície | Âncora | Medido | Por quê |
|---|---|---|---|
| Fundo da conversa (≈80% da tela) | `.custom-css-chat-messages` | `#efeae2` + papel de parede SVG | sem regra nossa; base é `#messages` (ID) |
| Botão do microfone (o que aparece; o enviar fica oculto) | `.custom-css-chat-mic` | verde `#008069` | sem regra nossa |
| Avatares (topo, lista, item) | `.custom-css-chat-avatar`, `-sidebar-avatar`, `-list-avatar` | verde `#1daa61` | só o raio era estilizado |
| Topo da lista | `.custom-css-chat-sidebar-header` | cinza `#f0f2f5` | sem regra nossa |
| **"Continuar a conversa anterior"** (o que o operador viu ao voltar pelo card) | `.custom-css-chat-entrada-continuar` | fundo **verde** + texto **azul** | a regra só punha `color`; o fundo é `var(--wa-accent)` |
| "Começar nova" | `.custom-css-chat-entrada-comecar-nova` | texto verde `#008069` | base `.entrada-botao.entrada-secundario` (0,2,0) vence a nossa (0,1,0) |
| Marca redonda do cartão de entrada | *(sem âncora — `.entrada-marca`)* | verde `var(--wa-accent)` | só muda pela **Aparência** da conexão |
| Tela de carregamento | `.custom-css-chat-loading*` | padrão | sem âncora que a limite ao canal |
| Fonte | — | cai em `system-ui` | a página não carrega "Plus Jakarta Sans" |

- **[M]** A media query da página (`max-width: 767px`) só muda layout (lista/voltar/ícone); as cores
  acima valem igual no celular. *(Inferido do CSSOM; a janela do navegador de medição não estreitou.)*
- **[M]** A conexão está **sem Aparência** (`body` sem `marca-colorida`; título do topo "Entregô Vila
  Cruzeiro" = nome da empresa). **[D]** A aba *Página de entrada › Aparência* tem **Cor principal**,
  **Nome no topo**, **Frase** e **foto** e "vale para o link de atendimento e para o canal" (*Chat Externo*).

---

## 2. Correção do CSS (Onda 1 — independente, pode sair hoje)

1. **Aparência da conexão (documentado, sem CSS):** Cor principal `#2c67ea`, Nome no topo "Movee",
   foto da marca. É o único caminho para a marca redonda da entrada e a tela de carregamento.
   **[H]** que `--wa-accent` siga a Cor principal — conferir com o script abaixo.
2. **Complemento do arquivo** `infra/cmv/chat-externo-app-motorista.css` (acrescentar; validado ao
   vivo por injeção local na página, todos os alvos passaram a `rgb(44,103,234)` / `#f9f2e8`):

```css
/* CMV-INICIO app-motorista: fundo da conversa */
.custom-css-chat-app[data-canal-estado] .custom-css-chat-conversation {
  background: #f9f2e8 !important;
}
.custom-css-chat-app[data-canal-estado] .custom-css-chat-messages,
.custom-css-chat-app[data-canal-estado] .custom-css-chat-history {
  background-color: #f9f2e8 !important;
  background-image: none !important;
}
/* CMV-FIM */

/* CMV-INICIO app-motorista: microfone e envio de audio */
.custom-css-chat-app[data-canal-estado] .custom-css-chat-mic,
.custom-css-chat-app[data-canal-estado] .custom-css-chat-rec-send {
  background: #2c67ea !important;
  color: #ffffff !important;
}
/* CMV-FIM */

/* CMV-INICIO app-motorista: avatares */
.custom-css-chat-app[data-canal-estado] .custom-css-chat-avatar,
.custom-css-chat-app[data-canal-estado] .custom-css-chat-sidebar-avatar,
.custom-css-chat-app[data-canal-estado] .custom-css-chat-list-avatar {
  background-color: #2c67ea !important;
  color: #ffffff !important;
}
/* CMV-FIM */

/* CMV-INICIO app-motorista: topo da lista, campo e voltar */
.custom-css-chat-app[data-canal-estado] .custom-css-chat-sidebar-header {
  background: #ffffff !important;
  color: #0f1849 !important;
  border-bottom: 1px solid #e7ddcd !important;
}
.custom-css-chat-app[data-canal-estado] .custom-css-chat-sidebar-title,
.custom-css-chat-app[data-canal-estado] .custom-css-chat-input,
.custom-css-chat-app[data-canal-estado] .custom-css-chat-back {
  color: #0f1849 !important;
}
/* CMV-FIM */

/* CMV-INICIO app-motorista: botoes da pergunta da entrada */
.custom-css-chat-entrada-continuar {
  background: #2c67ea !important;
  color: #ffffff !important;
}
.custom-css-chat-entrada-comecar-nova {
  background: transparent !important;
  color: #2c67ea !important;
  border: 1px solid #2c67ea !important;
}
/* CMV-FIM */
```

   E **remover** do bloco "entrada e=" a regra conjunta `.custom-css-chat-entrada-continuar,
   .custom-css-chat-entrada-comecar-nova { color… }` (era ela que deixava azul sobre verde).
   `conferir_seletores.py` neste documento: ver §8.

3. **Teste reprodutível** — novo `infra/cmv/verificar-css-chat-externo.js` (colar no console da
   página, em `e=` e em `h=`; sem rede, sem escrita). Para cada regra de `#custom-css-chat`: casa
   algum elemento? o valor computado é o declarado? E uma lista fixa de superfícies que **não podem**
   ficar no verde padrão (`messages`, `mic`, `avatar`, `entrada-continuar`…). Sai `0 FALHA` ou a lista.
   Guarda anti-oco: aborta se `#custom-css-chat` não existir ou tiver 0 regras. Foi este o método
   usado na medição acima.
4. **Fonte:** manter a pilha com `system-ui` (decisão D6). `@import` de fonte no campo é **[H]**
   (a CSP da página só restringe `script-src`; não se sabe se o campo aceita `@import`).

Com a V2 (abaixo) o motorista deixa de ver a tela de entrada; o CSS dela vira só rede de segurança.

---

## 3. O que o modelo do CMV permite

| Pergunta | Resposta | Fonte |
|---|---|---|
| Um ticket por contato por conexão? | Sim nas outras conexões: `createTicketAPI` "devolve esse ticket, sem criar outro". | [D] *API Criar Ticket* |
| E no Chat Externo? | Um ticket **por conversa (hash)**; o mesmo contato pode ter vários abertos, em setores diferentes. | [M] 175887/175888/175889 |
| Criar ticket por API no Chat Externo | Recusado: `400 ERR_CHAT_EXTERNO_SO_PELA_PAGINA`. | [D] *API Criar Ticket* |
| Mensagem do cliente por API | Não existe. `insertMessage` só grava histórico "sem disparar webhook nem robô". | [D] *Atualizações 2026-12-04* |
| Fixar/trocar o setor de UM ticket | `POST /api/tickets/updateAPI {ticketId, queueId}`; avisa o webhook com `origemDoEvento: "api"`. | [D] *API Atualizar Ticket* |
| Transferir por setor em massa | `changequeue` move **todos** os tickets da conexão — **não usar**. | [D] *API Transferir Tickets para um Setor* |
| Retomada depois de encerrado | "Novo ticket ao reabrir" desligado → **mesmo ticket**, protocolo novo; cliente escreve na mesma página. | [D] *Chat Externo* |
| Setor na retomada | Encerrado fica sem setor [M]; se o menu volta, é **[H]**. | — |
| Webhook identifica o ticket | `chamadoId`, `queueId`, `ticketData.contact`, `reabertura`. | [D] *Webhooks da Conexão* |
| WebChat | Widget embutido; formulário com campos próprios; sem identidade por API; um atendimento por visitante. | [D] *Web Chat* |

**Conclusão:** o Chat Externo é o **único** canal em que "vários tickets do mesmo contato, um por
setor, numa conexão só" já acontece. O que falta é **quem guarda o endereço (`c`,`h`) de cada
conversa** — hoje é o navegador (1 só, 24 h); tem de ser o hub.

---

## 4. Alternativas

Pedidos: **P1** CSS · **P2** identificado sem digitar/sem telefone · **P3** setores separados, 1 conexão,
histórico por setor, pivô · **P4** sem duplicata/organizado.

| | (a) Chat Externo como está | (a+) **Conversa por motorista×setor endereçada pelo hub** | (b) Chat nativo no app sobre API | (c) WebChat | (d) Entrada autenticada pedida ao CMV |
|---|---|---|---|---|---|
| P1 | ✅ (Onda 1) | ✅ | ✅ (UI própria) | parcial (cores do widget) | ✅ |
| P2 | ❌ formulário | ✅ identidade = sessão do app | ✅ | ❌ formulário | ✅ |
| P3 | ❌ menu + 1 memória | ✅ 1 hash por setor | ❌ 1 ticket por contato×conexão; sem API de mensagem do cliente | ❌ | parcial (pede `queueId`) |
| P4 | ❌ | ✅ `UNIQUE(conta, setor)` | — | ❌ | ✅ |
| Deduplicação | — | reusa `cmv-client`, webhook, outbox, tela do hub | UI + armazenamento de mensagens novos | conexão e CSS novos | reusa tudo |
| Segurança | telefone digitado não verificado; link `e=` público no bundle | `h` só sai para o dono autenticado; link `e=` sai do bundle | boa | igual a (a) | a melhor |
| Escala/performance | — | 1 criação por motorista×setor (preguiçosa); depois só leitura no hub | polling + mídia no hub | — | igual a (a+) |
| Depende do CMV | não | **a criação servidor-a-servidor**: hoje só pela rota pública da página (não documentada) | recurso novo grande | não | recurso novo |
| Esforço | 0,5 dia | ~5–7 dias | semanas | ~3 dias, não atende | CMV + 2 dias |

- **(b) não fecha com a API de hoje**: não há chamada para entregar mensagem do cliente, e fora do
  Chat Externo o ticket é um por contato×conexão — o histórico por setor exigiria uma conexão por setor.
- **(c) não atende** P2–P4.

---

## 5. Recomendação: (a+), em dois degraus

**Desenho.** O app mostra os setores (os já escolhidos na tela "Chat do app"); ao tocar num setor, o
backend devolve o link `?c=&h=` **daquela** conversa daquele motorista e o app redireciona. O hub guarda
uma conversa por `(conta_motorista_id, setor_id)`.

```
App /chat (lista de setores, não lidas)
   └─ POST /api/v1/motorista/chat/conversa {setorId}        identidade = cookie (constitution §I–III)
        backend: existe (conta, setor)?  → devolve {url}
                 não existe → abre conversa no CMV → lê ticketId → fixa o setor → grava → {url}
CMV ── webhook (chamadoId) ──▶ backend: chamadoId → (conta, setor) → push "Financeiro respondeu" → /chat?setor=6
```

**Abrir a conversa no CMV (único ponto que depende do CMV):**

- **Degrau 1 — definitivo (pedido pequeno ao CMV, substitui o ENTRADA-AUTENTICADA):** rota autenticada
  pelo Token da Conexão, p.ex. `POST /api/chat-externo/conversa {contactId | number, name, queueId}` →
  `{c, h, ticketId}`, já no setor, sem menu, com selo "identidade informada pelo sistema integrado".
- **Degrau 0 — hoje, só com o "de acordo" do CMV (decisão D1):** o backend chama a rota pública que a
  página usa [M] (`external-chat-entrada/{e}/conversa`, com o telefone do cadastro, ou `semTelefone` +
  nome), lê `ticketId` no `/config` do canal [M] e fixa o setor com `updateAPI` [D]. Risco declarado:
  rota interna da página (pode mudar a cada versão), limitador por origem, e contorna a intenção de
  `ERR_CHAT_EXTERNO_SO_PELA_PAGINA`. Por isso fica **atrás de uma única função do `cmv-client`**
  (`abrirConversaCanal`), trocada pelo Degrau 1 sem tocar no resto.
- **Sem o de acordo:** entram só a Onda 1 (CSS) e o pedido do Degrau 1; nada de V2 até o CMV entregar.

**O que cada pedido ganha:** P2 — o motorista nunca vê formulário; sem telefone entra como
`semTelefone` e o contato é renomeado para "Nome — CPF" (`contact/update`, já no cliente). P3/P4 — um
hash por setor, `UNIQUE(conta, setor)`, pivô = voltar e tocar outro setor; histórico de cada setor fica
no seu hash. Segurança — o link `e=` sai do bundle (`NEXT_PUBLIC_CHAT_EXTERNO_URL` deixa de existir) e
pode ser **regenerado** e guardado só no servidor; push por `chamadoId`, não por telefone (resolve a D3
"telefone de mais de uma conta").

---

## 6. Plano em ondas

**Onda 0 — spike (PARADA: escreve no CMV com a conta de teste 1846; exige autorização).** Valida, com
evidência em `docs/specs/chat-motorista/evidencias/`:
- H1 a rota de entrada responde fora do navegador (sem `Origin`) e qual é o limite por origem;
- H2 `updateAPI {queueId}` com o token da conexão 161 funciona em ticket do Chat Externo e **o menu de
  saudação não aparece** na primeira mensagem;
- H3 o hash não vence (abrir depois de 24 h); encerrar → escrever → mesmo `ticketId`?; o setor volta
  vazio? o menu reaparece? (define se o backend re-fixa o setor no aviso `reabertura: true`);
- H4 **segurança**: entrando com o telefone de um contato existente, a lista lateral mostra protocolos
  antigos dele? Se sim, é exposição **já em produção** (link `e=` público + telefone não verificado) e a
  V2 abre as conversas como `semTelefone`;
- H5 `--wa-accent` segue a Cor principal.
Critério de saída: H1 e H2 verdes, senão volta ao operador (Degrau 1 vira pré-requisito).

**Onda 1 — CSS (independente).** `infra/cmv/chat-externo-app-motorista.css` (complemento §2),
`infra/cmv/verificar-css-chat-externo.js`, Aparência da conexão. PARADA: operador cola o CSS e ajusta a
Aparência; prova = script com `0 FALHA` em `e=` e `h=`.

**Onda 2 — banco e cliente.**
- `infra/hub/migrations/0138_chat_motorista_conversa_por_setor.sql`: tabela `ChatMotoristaConversa`
  (`conta_motorista_id` FK, `setor_id int`, `empresa_ref`, `hash`, `ticket_id`, `nao_lidas`,
  `ultimo_evento_em`, `UNIQUE(conta_motorista_id, setor_id)`, índice único em `ticket_id`); RLS sem
  GRANT; RPCs `SECURITY DEFINER` no padrão da 0136: `hub_chat_conversa_obter`, `_reservar` (advisory
  lock por conta×setor), `_registrar`, `_por_ticket`, `_marcar_lida`. O `hash` nunca vai a log.
- `backend/lib/cmv-client.js`: `abrirConversaCanal`, `lerConfigCanal`, `fixarSetorTicket` (classificação
  de erro e tempo limite já existentes). Testes com stub + registrar no `package.json`
  (`checar-testes-orfaos.js`).

**Onda 3 — rotas do motorista.** `backend/routes/motorista-chat.js`: `GET /api/v1/motorista/chat/setores`
(ids de `ChatAppConfig` ∩ `listarSetores`, cache 60 s single-flight, não lidas) e
`POST /api/v1/motorista/chat/conversa`. Recusa setor fora da lista; limite por conta; idempotente.
Extrair de `hub-chat-app.js` a leitura dos setores para `lib/cmv-setores.js` (um módulo, dois usos).

**Onda 4 — webhook e push.** `routes/cmv-webhook.js`: resolver `chamadoId` → conversa; push com o nome
do setor e link `/chat?setor=<id>`; `nao_lidas++`; em `reabertura` re-fixar o setor (se H3 pedir).
`0138` estende `hub_cmv_webhook_registrar` (migration nova, nunca editar a 0136).

**Onda 5 — app.** `frontend_motorista/app/(app)/chat/page.tsx` vira a lista de setores (antes de propor a
tela: hoje o setor só aparece no menu de saudação do CMV e na tela "Chat do app" do hub — usar os mesmos
nomes); `?setor=` redireciona direto; `lib/chat-externo.ts` passa a validar a URL devolvida pela rota;
card e service worker seguem em `/chat`. Remover `NEXT_PUBLIC_CHAT_EXTERNO_URL` do Dockerfile.

**Onda 6 — hub.** Tela "Chat do app": saúde por setor (conversas, falhas de abertura). Sem mudança no
`PUT` de setores.

**Onda 7 — fechamento.** Revisão adversarial (rito 1b), E2E do app pelo driver, PR.
**PARADAS de produção (5 gates):** `pg_dump` + 0138; `--env-add` do token de entrada (`CMV_CHAT_ENTRADA`);
3 imagens; regenerar o link de entrada no CMV; prova de bundle (a URL `e=` **não** pode mais aparecer no
bundle do app).

---

## 7. Decisões do operador antes da execução

| # | Pergunta | Recomendado |
|---|---|---|
| D1 | O CMV dá o "de acordo" para o hub abrir a conversa pela rota da página (Degrau 0) enquanto a rota autenticada (Degrau 1) não existe? | **Sim**, com o pedido do Degrau 1 aberto no mesmo dia. Sem o de acordo: só CSS agora. |
| D2 | Autoriza o spike da Onda 0 (cria tickets de teste na conexão 161 com a conta 1846)? | **Sim.** |
| D3 | Conversa aberta com o telefone do cadastro (cai no contato "Nome — CPF" já criado) ou sempre `semTelefone` + renomear? | **Telefone do cadastro**, salvo se H4 mostrar exposição na lista lateral. |
| D4 | Agente transfere um ticket de setor pelo painel: permitir (mistura históricos) ou manter o "transferir" escondido? | **Manter escondido** (regra que já existe no "CSS desta empresa"). |
| D5 | Os 3 tickets abertos do teste (175887/88/89) e os contatos/tickets de teste: encerrar antes da virada? | **Sim**, pelo operador no painel. |
| D6 | Fonte: aceitar `system-ui` na página do CMV? | **Sim.** |
| D7 | Aparência da conexão: Cor principal `#2c67ea`, Nome no topo "Movee", foto da marca? | **Sim.** |
| D8 | Depois da virada, regenerar o link de entrada (o atual está no bundle público)? | **Sim.** |

## 8. Verificação deste documento

`python3 /root/.claude/plugins/marketplaces/chatmasterveloz/skills/cmv-painel-css-js/scripts/conferir_seletores.py docs/plans/chat-motorista/PLANO-V2-IDENTIDADE-SETORES-CSS.md`
— rodado em 2026-12-08: catálogo WS-30.388.0, 16 nomes conferidos, 0 problemas, 0 avisos (exit 0).
O script só prova que os nomes existem no catálogo; o efeito foi provado à parte, por injeção local
na página (§2).

## 9. Decisões tomadas pelo operador (2026-12-08)

D1 **sim** (Degrau 0 agora, atrás de `abrirConversaCanal`; Degrau 1 especificado em paralelo) ·
D2 **sim** (spike autorizado na conexão 161 com a conta 1846) · D3 **telefone do cadastro** (troca para
`semTelefone` se H4 mostrar exposição) · D4–D8 **aceitas** como recomendado (D5: o agente encerra os
tickets de teste ao final do spike, pelo MCP `atendimento`).

**Consequências do spike (2026-12-08, ver `docs/specs/chat-motorista/evidencias/spike-onda0-2026-12-08.md`):**
**setor de entrada único na conexão** — o `PUT` da tela "Chat do app" grava no hub a lista completa de setores (é a que
o app lista), mas envia ao CMV só o **primeiro** (`queueIds` com 1 item): com um setor marcado o CMV nunca monta o menu
de saudação, nem na reabertura (H3); o setor certo da conversa é fixado pelo app (`updateAPI`) e re-fixado pelo webhook
em `ticketData.reabertura`. O limite de 5 entradas por janela por origem (H1) vira `429 CMV_OCUPADO` + `Retry-After` em
`POST /motorista/chat/conversa`. O botão "Começar nova conversa" da página do canal é escondido por CSS (v4).
