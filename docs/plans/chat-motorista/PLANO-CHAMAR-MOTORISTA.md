# Chamar motorista pelo hub — plano

Data: 2026-12-16 · base: main `2bcde8a` · desenho: database-architect, backend-architect, ui-ux-designer (só leitura; afirmações conferidas no código).

## Problema medido

- A equipe da Movee **não consegue iniciar** conversa com motorista que nunca abriu o chat do app. No Chat Externo do CMV a conversa "começa sempre pelo cliente, na página": o botão **Novo** do painel não lista a conexão, e `POST /api/tickets/createTicketAPI` responde `400 ERR_CHAT_EXTERNO_SO_PELA_PAGINA` (artigos "Chat Externo" e "API Criar Ticket" da Central do CMV).
- Para quem **já abriu** o chat, escrever já funciona: webhook acha a conta pelo ticket (`0138:268-275`), push "<Setor> respondeu" com `/chat?setor=X`, app reabre o mesmo `c/h`.
- Tráfego real (conexão 161 "App Motoristas", 30 dias até 16/12): 21 atendimentos (Financeiro 8, Super Entregador 5, Operacional 4, sem setor 4).

## Solução

Botão **"Chamar motorista"** na ficha do motorista do hub. O backend abre a conversa da conta×setor pela mesma entrada pública que o app usa e devolve **só o `ticketId`**; o atendente escreve nesse atendimento no CMV. Dali em diante vale o caminho que já funciona (webhook → push → app).

Descartados: pré-abrir as ~970 contas (5 entradas/min/IP ≈ 3,2 h por setor, ~970 tickets vazios, `CMV_OCUPADO` para motoristas reais); casar ticket desconhecido por telefone (telefone não verificado, sem `c/h` para gravar). Paliativo até entrar: mandar pelo WhatsApp o link `https://app.motorista.moveelog.com.br/chat?setor=X`.

## Revisão 16/12 (operador) — prevalece sobre as fases abaixo onde conflitar

Três regras novas:

**R1. Toda entrada no Chat Externo é feita SEM telefone** (app e hub), com o nome do cadastro.
- Medido na conexão 161, 21 tickets em 30 dias:
  - as entradas sem telefone (`numero` = `client_<n>`) gravaram no CMV **o nome que mandamos** ("Nome Completo — CPF …");
  - com telefone, o nome **não** é o nosso: o CMV usa o do contato que já existe com aquele número, e quando cria um contato novo o nome é o próprio número.
  - Logo, sem telefone é o único jeito de garantir que o atendente ache o motorista pelo nome completo.
- Ao contrário do que um trecho do artigo "Chat Externo" sugere ("nome gerado automaticamente"), o dado medido mostra que o CMV usou o nome que mandamos. Ainda assim, guarda: depois de cada entrada, conferir o nome do contato e, se divergir, corrigir pela API Atualizar Contato.
- Efeitos:
  - deixa de existir `CMV_TELEFONE_OBRIGATORIO` e a retentativa do #367 (o código sai);
  - contas sem celular passam a poder usar o chat;
  - o webhook passa a achar a conta **só pelo ticket**, porque o telefone deixa de ser identidade do chat (o fallback por telefone fica só para conversas antigas).
- Custo:
  - cada entrada sem telefone cria um contato novo no CMV, então são até 1 contato por conta×setor (2 tickets da mesma conta já geraram 2 contatos `client_` em 15/12);
  - a busca por nome no CMV pode devolver mais de um contato da mesma pessoa, um por setor. Aceito.
- Dependência: a conexão 161 precisa manter ligado **"Permitir entrar sem telefone"**. Se for desligado, toda entrada falha. O smoke do deploy confere isso.
- Fica igual: o contato "Nome — CPF" do WhatsApp mantido pelo `cmv-contato-sync` é outra coisa.

**R2. Todo atendimento aberto por entrada é encerrado pela API logo em seguida** (app e hub).
- Chamada: `POST /api/messages/finish {ticketId}`, artigo "API Encerrar Ticket", selo Todas, Token da Conexão já salvo.
- Na fila do CMV só aparece atendimento quando o motorista de fato escreve, sem tickets vazios.
- Volta para **Aguardando** quando o motorista escreve. Volta para o atendente quando ele clica **Reabrir** (artigo "Chat Externo": reabre no mesmo Setor e fica com quem reabriu).
- A mensagem do atendente num atendimento encerrado ainda chega ao motorista ("API Chat Externo Mensagem de Texto").
- Pré-condição crítica: na conexão 161, **"Novo ticket ao reabrir" DESLIGADO**. Desligado, o motorista que volta a escrever reabre **o mesmo ticket**, com protocolo novo, e o `ticket_id` gravado segue valendo para o webhook. Ligado, nasce ticket novo e, sem telefone, o webhook não acha a conta.
  - Conferir na tela da conexão (Comportamento) antes da F2. O MCP não mostra esse campo.
  - Provar com a conta de teste: entrada → encerrar → motorista escreve → mesmo ticketId no CMV.
- Encerrar faz parte da abertura: entrada → registrar → ler ticket → fixar setor → **encerrar** → gravar.
  - Falha ao encerrar não derruba a conversa: o motorista já tem o canal. Fica marcado para nova tentativa e a gente registra só o log.
  - Mesma trava `chat_conversa:<conta>:<setor>`.
- A mensagem de conclusão da conexão está vazia (`conclusao: null`, medido), então encerrar não manda nada ao motorista. Se alguém preencher, ela passa a sair a cada abertura. O smoke confere isso.

**R3. No hub, "Chamar motorista" = abrir (R1) + encerrar (R2) + devolver o ticket.**
- O atendente abre o atendimento no CMV, clica **Reabrir** e escreve, ou escreve direto: a mensagem chega e o atendimento continua encerrado.
- O motorista recebe o push pelo webhook, que acha a conta pelo ticket, já provado em H2.

Medir na F2, antes de codar:
- se `/api/messages/finish` aceita ticket de Chat Externo;
- qual evento de webhook o encerramento gera. Ele não pode virar push "respondeu", porque não traz `fromMe` + `userId`; confirmar.

## Achado de 16/12 — canal gravado que o CMV não conhece mais (entra na F1/F2)

Reproduzido pelo operador: contato **excluído no CMV** → o app abre o setor e a página do CMV diz "Conversa não encontrada". O backend reaproveita o `c/h` gravado (`pronta`, sem chamada ao CMV — 0 linhas de log, nenhum ticket novo no Operacional), então o motorista fica **preso para sempre** naquele setor; o "Chamar motorista" herdaria o defeito.

Correção (desenhar na F2, medir antes): ao reaproveitar, validar o canal com `lerConfigCanal(c,h)`; se o CMV disser que não existe, descartar a linha (RPC `..._descartar`, mesma trava `chat_conversa:<conta>:<setor>`) e seguir para entrada nova. Para não gastar uma chamada ao CMV em toda abertura: validar só quando a última validação tiver mais de N horas (coluna `validado_em`). **Medir antes:** qual resposta o CMV dá para canal inexistente (status/código) e se `lerConfigCanal` consome a cota de 5/min (log `cmv-client.js:182`).

## Fase 0 — provar no CMV ANTES de codar (operador, sem código)

Simula exatamente o que o hub fará, com uma conta de teste:

1. No app, abrir o chat num setor e **não mandar nada** (é a mesma entrada que o hub fará).
2. No painel do CMV, o atendente escreve nesse atendimento.

| # | Hipótese | Passa se |
|---|---|---|
| H1 | atendente escreve em ticket só com a entrada, sem mensagem do contato | a mensagem sai e aparece no app ao abrir o setor |
| H2 | a resposta gera o webhook com `fromMe=true` e `mensagem.userId` | chega o push "<Setor> respondeu" no celular |
| H3 | o CMV não fecha sozinho o ticket vazio | repetir 1–2 com ~1 h de intervalo entre abrir e escrever |
| H4 | a entrada não aparece no CMV como mensagem "do motorista" | ler o atendimento no painel |

Qualquer H falhando muda o desenho → parar e reavaliar.

**Resultado 16/12 ~20:00 BRT (setor Financeiro, conta de teste do operador):** H1 ✅ mensagem apareceu no app · H2 ✅ push chegou (log: `abrirConversaCanal status=200` → `lerConfigCanal status=200` → webhooks `registrado` → `push`) · H4 ✅ o CMV mostra só a mensagem do atendente. **H3 dispensado**: o encerramento automático do CMV ("Encerrar por Inatividade", opcional, por conexão) só age na aba Atendendo, e o ticket aberto pelo hub nasce em Aguardando; 4 tickets da conexão 161 seguiam Aguardando havia dias em 16/12; e, se encerrado, a mensagem do atendente ainda chega e o **Reabrir** volta no mesmo setor (artigos "Encerrar por Inatividade" e "Chat Externo"). No uso real o atendente escreve logo após chamar.

## Decisões do operador

Decidido em 16/12: **D1 = todos os papéis** (admin_plataforma, admin_entidade, operador, financeiro, financeiro_aprovador — este último explicitamente, não herda; `leitura` fora por decisão do operador); **D3 = selo "Conversa já aberta" aprovado**. D2 sem resposta → default do hub: grupo Movee via `hub_empresas_grupo_movee()`.

Proposta original

- **D1 papéis**: proposta `admin_entidade` + `operador`. Financeiro tem 8/21 atendimentos; se entrar, `financeiro` **e** `financeiro_aprovador` juntos (o segundo não herda permissão nova — CLAUDE.md).
- **D2 escopo**: hoje grupo Movee = {6}. Com filiais, equipe de uma filial chama motorista de outra do grupo?
- **D3 rótulo**: não existe texto para "conversa já existia". Proposta: selo `Badge secondary` "Conversa já aberta".

## Fase 1 — banco (migration 0143, aditiva e idempotente) · database-architect

- Permissão `chat_app.chamar_motorista` (módulo `chat_app`, padrão `0136:524-535`), papéis conforme D1. Não reaproveitar `chat_app.configurar`: ela muda setores/saudação (`0136:459-495`).
- **Deduplicação**: extrair o miolo das RPCs de 0138 para funções internas por id de conta (`hub_chat_conta_elegivel(p_conta)`, `hub_chat_conversa_abrir_conta(p_conta, p_setor, p_zerar)`, `_registrar/_fixado/_liberar_conta`), `REVOKE ALL FROM PUBLIC`, `SECURITY DEFINER`, `search_path = public, pg_temp`. As 5 RPCs do app viram invólucros com a **mesma assinatura** (GRANTs de `0138:339-345` seguem valendo).
- RPCs da equipe `hub_chat_equipe_conversa_{abrir,registrar,fixado,liberar}(p_conta, p_setor, …)` com guarda comum: `hub_adiantamento_tem_permissao('chat_app.chamar_motorista')` + empresa ativa no grupo Movee + conta elegível. **Nunca** forjam a claim `motoristaCnpj`.
- Caminho da equipe **não zera `nao_lidas`** (o app zera em `0138:126`) e o estado `pronta` **devolve `ticketId`** (hoje não devolve — sem isso reutilizar gastaria chamada ao CMV).
- Mesma trava `chat_conversa:<conta>:<setor>` (`0138:122`) e mesma reserva de 45 s: equipe×equipe ou equipe×motorista simultâneos = 1 entrada no CMV.
- Prova **em banco** (`infra/hub/testes/hub-chat-motorista-db.sh`; stub não vê trava/GRANT): sem permissão → `PERMISSAO_NEGADA` (incl. `financeiro_aprovador` se D1 o excluir); funções internas sem EXECUTE para `authenticated`; 2 sessões em paralelo → 1 `reservada` + 1 `ocupada`; `nao_lidas` intacto; regressão dos invólucros do app; `migrate.sh` 2×.

## Fase 2 — backend · backend-architect

- **Deduplicação**: `lib/chat-conversa-abrir.js` com `abrirConversa({ porta, cliente, setorId, dormir, podeEntrar })` = linhas 91-126 de `routes/motorista-chat.js` (espera 8×1 s, reserva → `abrirConversaCanal` → registrar, libera reserva no erro, `RESERVA_PERDIDA`). A rota do app passa a delegar; **`tests/hub-motorista-chat-rotas-unit.test.js` fica intocado e verde** = prova de comportamento igual.
- Rota `POST /api/v1/hub/chat-app/chamar {contaMotoristaId, setorId}` em `routes/hub-chat-app.js` (já montado em `server.js:2861`; `server.js` não muda), via `rota(..., 'chat_app.chamar_motorista', ...)` com limitador próprio por usuário (20/15 min).
- Respostas: 200 `{ticketId, reutilizada}` · 400 `VALIDACAO` · 409 `CONVERSA_EM_ABERTURA` + Retry-After · 422 `CHAT_INDISPONIVEL`/`SETOR_NAO_PERMITIDO`/`CMV_TELEFONE_OBRIGATORIO` · 429 `CMV_OCUPADO`/`HUB_SEM_VAGA`/`LIMITE_EXCEDIDO` + Retry-After · 502 `CMV_RECUSOU` · 503 `CMV_INDISPONIVEL`/`CMV_DESLIGADO`. Testar o 429 **antes** do `tipo` do erro (o 429 do CMV vem como `indisponivel`, `cmv-client.js:139`).
- **Segurança**: nunca devolver `h`, URL do canal, nome, telefone ou CPF ao browser nem a log. Auditoria `chat_app.chamar_motorista` (quem, conta, setor, resultado) via `registrarAuditoria`, sem PII.
- **Performance/escala**: reutilizar conversa = zero chamadas ao CMV. Teto do hub de **2 entradas/min** em memória (`podeEntrar`), sobrando ≥3/min para os motoristas; `ponytail:` vale para 1 réplica (mesmo precedente de `cmv-client.js:157`). Sem fila: clique humano + Retry-After basta.
- Testes: `tests/hub-chat-conversa-abrir-unit.test.js` (novo, registrar no `package.json` em `test` e `test:hub:unit`; `checar-testes-orfaos.js` exit 0) + rota em `tests/hub-chat-app-rotas-unit.test.js` (403 sem RPC, 200 novo/reutilizado, 3ª no minuto → `HUB_SEM_VAGA` sem CMV, sem `h` na resposta/auditoria, claims sem `motoristaCnpj`). Controles negativos com guarda anti-oco: tirar `podeEntrar`; inverter 429×tipo; devolver URL.
- Integração: `hub-chat-motorista-integration.sh` cobre 403/400/503 `CMV_DESLIGADO` (CMV vazio no driver).

## Fase 3 — hub (frontend_v2) · ui-ux-designer

- **Onde a informação já aparece hoje**: ficha do motorista `app/hub/dashboard/motoristas/[id]/page.tsx` (card "Conta de acesso vinculada" `:530-597` com as ações da conta; telefone só em "Dados da EntreGô" `:669`); setores do chat em `chat_app/page.tsx` ("Setores que aparecem no app" `:132`), protegido por `chat_app.configurar`; textos do app em `frontend_motorista/lib/chat-externo.ts:14-25`.
- Botão no `CardHeader` do card "Conta de acesso vinculada", no molde de "Buscar dados EntreGô" (`:609-629`); desabilitado com `title` se não há conta vinculada. Lista de motoristas descartada (card inteiro já é `<Link>`).
- `AlertDialog` + `Select` (Base UI, `items` no Root) com os setores `noApp=true` — vindos de um **GET novo** protegido pela permissão nova (o GET de config exige `chat_app.configurar`, `hub-chat-app.js:22,88`).
- Estados no vocabulário existente: "Abrindo…" (app), "Muitas conversas novas agora. Tente de novo em N segundos.", `MENSAGENS_CHAT_APP.CMV_INDISPONIVEL/CMV_DESLIGADO`; sucesso com nº do atendimento + link "Abrir no Chat Master Veloz" (`rel=noopener`); D3 para "já aberta". `aria-live`, `min-h-11 sm:min-h-8`, trava de duplo clique por `useRef`.
- Visível só com `permissoes.includes('chat_app.chamar_motorista')` (padrão `:135-141`); rótulo em `lib/hub/rotulo-permissao.ts`.
- Gates: `tsc`, vitest, `next build`, detector impeccable 0, E2E do hub pelo driver com **stubs de contrato completo**.

## Fase 4 — fechamento (rito)

Branch `feat/chat-chamar-motorista` em worktree · gates com números · **revisão adversarial independente sobre o diff** (backend + banco + UI) antes do PR · PR · merge · build backend + frontend_v2 a partir da main (df/swap) · deploy com os 5 gates: migration 0143 (com `pg_dump -t` antes) → backend → frontend_v2 · prova de bundle · teste real: chamar uma conta de teste pelo hub, atendente escreve, push chega.

## Revisão adversarial (16/12) — medida antes de aceitar

Aceitos e corrigidos (com controle negativo):
- encerramento re-tentado em outra abertura podia fechar atendimento em que o motorista/atendente já escreveu → encerra **só na mesma requisição da entrada**; falhou = ticket vazio em Aguardando (mal menor);
- descarte do canal disparava com recusa de negócio ou corpo ilegível → **só o 404** descarta; 2xx ilegível sobe `CMV_INDISPONIVEL`;
- hub: foco perdido no sucesso (vai para "Fechar"), `aria-live` duplicado, resposta de abertura anterior aparecendo no diálogo reaberto.

Não procederam (medidos): revalidação gastar a cota de 5/min — `lerConfigCanal` tem limitador próprio de **60/min** (log de produção `restante=59 reset=60`); auditoria mascarar o erro — `registrarAuditoria` é best-effort com try/catch.
Aceitos como estão (menores): ticket órfão quando a reserva de 45 s expira no meio (raro); `LIMITE_EXCEDIDO` não segura o botão (o backend barra).

## Deploy e prova (F4)

- **Ordem:** 0143 → backend → frontend_v2. **Rollback na ordem inversa:** backend (e frontend) primeiro, depois a 0143 — backend novo sem a 0143 dá 502 em conversa reaproveitada.
- **Smoke de config da conexão 161:** "Permitir entrar sem telefone" ligado; "Novo ticket ao reabrir" desligado; mensagem de conclusão vazia.
- **Provar com a conta de teste do operador (hipóteses do CMV real):**
  1. Operacional (canal apagado em 16/12) destrava: a página não diz mais "Conversa não encontrada" ⇒ o CMV responde 404 para canal apagado;
  2. setor nunca aberto: o atendimento nasce e fica **encerrado** (`/api/messages/finish` aceita Chat Externo); nenhum push falso ao encerrar;
  3. contato criado com o nome "Nome — CPF …" (busca por nome completo no CMV acha);
  4. motorista escreve → volta para Aguardando no **mesmo** nº de atendimento;
  5. hub "Chamar motorista" → atendente Reabre e escreve → push chega; chamar de novo → selo "Conversa já aberta".

## Ordem

F0 (operador) → D1–D3 → F1 → F2 → F3 → F4. F1 e F2 andam juntas no mesmo worktree (a rota depende das RPCs); F3 depende do contrato da F2.
