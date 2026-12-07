# Feature Specification: Chat do motorista pelo Chat Externo do CMV

**Feature**: `chat-motorista`
**Created**: 2026-12-07 · **Reescrita**: 2026-12-07 (onda 008, decisões 13–17)
**Status**: Draft (escopo novo)
**Fonte de verdade**: [`docs/plans/chat-motorista/PLANO.md`](../../plans/chat-motorista/PLANO.md) — decisões 1–17 do operador (não reabrir).
**Fatos do CMV**: [research.md §1](research.md) (artigo de cada fato; lacunas declaradas em §1 "O que a documentação NÃO diz").

## Contexto

O motorista do grupo Movee fala com as equipes (Cadastro, Financeiro, Operacional…) pelo **canal Chat
Externo nativo do Chat Master Veloz (CMV)**, conexão "App Motorista", do jeito que a plataforma é hoje:
o app abre a página da plataforma; a equipe responde na tela de atendimentos do CMV. O hub escolhe quais
setores a conexão oferece, pré-cria o contato de cada motorista com nome e CPF, e avisa o motorista
por push quando a equipe responde. O visual da página segue o protótipo aprovado, por CSS.

**Saiu do escopo (decisão 13)**: a tela própria de conversa do protótipo, mensagens e fotos guardadas no
hub, idempotência de envio, rotas de envio do motorista, upload de fotos, cache de setores, simulador do
CMV e a "API do lado do cliente" (`CONTRATO-API-CMV-CLIENTE.md` fica só como referência).

**Pilares pétreos**: deduplicação de código, segurança, escalabilidade e performance. Menos código é melhor.

| Ator | Papel |
|---|---|
| Motorista (grupo Movee, app) | abre o chat pelo card e conversa na página do CMV |
| Responsável no hub (`chat_app.configurar`) | escolhe os setores da conexão e acompanha a saúde |
| Equipe Movee (CMV) | responde na tela de atendimentos |
| Operador | cria a conexão/webhook, cola o CSS, guarda segredos, aplica migration e deploy |

## User Scenarios & Testing

### US1 — Motorista abre o chat pelo app (P1)

O card **"Fale com a Movee"** na tela inicial do app abre o link de entrada do Chat Externo em nova
aba/janela (a doc não documenta abrir dentro do app — L1). Na página, o motorista informa o telefone,
escolhe a equipe (pergunta da plataforma, com a saudação gravada pelo hub) e conversa.

1. **Dado** `NEXT_PUBLIC_CHAT_EXTERNO_URL` com `https://`, **quando** o motorista toca o card, **então**
   abre o link em nova aba (`target="_blank"`, `rel="noopener noreferrer"`).
2. **Dado** a variável vazia ou sem `https://`, **então** o card não aparece.
3. **Dado** a página do canal, **então** ela tem o visual do protótipo (CSS colado pelo operador — US4).

### US2 — Responsável escolhe os setores no hub (P1)

Tela **Chat do app** no hub: lista os setores do CMV ao vivo com uma chave "aparece no app" por setor,
a saudação (obrigatória) e o painel de saúde. Salvar grava os setores escolhidos **na conexão** do CMV.

1. **Dado** setores marcados e saudação preenchida, **quando** salva, **então** a conexão passa a ter
   exatamente esses setores (`queueIds` substitui a lista — F7) e a saudação, e a auditoria registra.
2. **Dado** o CMV recusou, **então** nada é gravado no hub e a tela diz "O Chat Master Veloz recusou a
   alteração. Nada foi gravado."
3. **Dado** um id que não está na lista atual do CMV, **então** `400 SETOR_DESCONHECIDO`.
4. **Dado** o CMV fora, **então** a tela mostra os setores gravados, sem nomes, com o aviso "Não foi
   possível falar com o Chat Master Veloz agora. Os setores abaixo são os últimos gravados." e salvar
   fica desabilitado.

### US3 — Todo motorista tem contato no CMV com nome e CPF (P2)

Toda `ContaMotorista` do grupo Movee **com telefone** ganha (ou atualiza) o contato no CMV com
`name` "Nome Completo — CPF 123.456.789-00" (ou "— CPF pendente"), `number` = telefone do hub e
`cpfcnpj`, por qualquer um dos 7 caminhos de cadastro, sem alterar nenhum deles.

1. **Dado** conta nova com telefone, **então** em até 1 min o contato existe no CMV (busca pelo número →
   atualiza se existe, senão cria — R3); duas sincronizações da mesma conta não duplicam.
2. **Dado** conta sem telefone, **então** não há pré-criação e o painel conta em "sem telefone".
3. **Dado** o CPF chega depois, ou nome/telefone mudam, **então** o contato é atualizado.
4. **Dado** conta fora do grupo Movee ou inativa, **então** nada vai ao CMV (dec-019).

### US4 — Visual da página do canal (P2)

Arquivo CSS comentado `infra/cmv/chat-externo-app-motorista.css`, colado pelo operador no campo "CSS do
Chat Externo", reproduz o protótipo (cores e raios do app) usando só âncoras do catálogo, com todo
seletor começando por `.custom-css-chat-app[data-canal-estado]` (só a página do canal, não o Modo
Alternativo — F2).

### US5 — Push quando a equipe responde (P2)

1. **Dado** o atendente responde pela tela (`fromMe:true`, `mensagem.userId` preenchido), **então** o
   motorista dono do telefone recebe o push **"Nova resposta no chat"** (texto do corpo: D1).
2. **Dado** o mesmo aviso chega 2× (`eventoId` igual), **então** 1 push só.
3. **Dado** várias respostas em 2 min, **então** 1 push só (cooldown).
4. **Dado** mensagem de robô/saudação/sistema (`userId` nulo) ou do próprio motorista, **então** sem push.
5. **Dado** assinatura `X-Assinatura-Conexao` errada, **então** `401` e nada é gravado.
6. **Dado** telefone sem conta, ou de mais de uma conta, **então** sem push, contado no painel (D3).

### Edge Cases

- Motorista sem push inscrito: o aviso fica na caixa de notificações do app (comportamento atual de `hub_notificacao_enfileirar`).
- Motorista entra na página com outro telefone: sem vínculo → sem push (risco aceito, decisão 15).
- Setor removido do CMV mas gravado no hub: aparece sem nome na tela para ser desmarcado.
- Página bloqueada pelo atendimento (`data-canal-estado="bloqueada"`): o CSS mantém a faixa legível.

## Requirements

- **FR-001** Card "Fale com a Movee" na home do app, abrindo `NEXT_PUBLIC_CHAT_EXTERNO_URL` em nova aba; escondido sem URL `https://`.
- **FR-002** Tela "Chat do app" no hub (módulo `chat_app`, permissão `chat_app.configurar`, só grupo Movee) conforme `contracts/hub-chat-app.md`.
- **FR-003** Gravar setores e saudação na conexão por `POST /api/whatsapp/update` (`queueIds`, `greetingMessage`) só com setores da lista atual; o hub só grava depois do 2xx.
- **FR-004** Outbox no banco (gatilhos em `ContaMotorista`, `EntregadorDocumento`, `Entregador`) + worker único com lease; sincronização idempotente por telefone (R3); ritmo de 1 conta/s; reintento exponencial até 8.
- **FR-005** CPF só sai do banco para a claim `hub_cmv_sync_worker`; nunca em log, resposta de API ou app.
- **FR-006** Webhook `POST /api/v1/integracoes/cmv/webhook` conforme `contracts/cmv-webhook.md`: HMAC antes do parse, dedupe por `eventoId`, push só para resposta de atendente, corpo nunca logado nem guardado.
- **FR-007** Painel de saúde (fila, erro, sem telefone, CPF pendente, último aviso do webhook, push sem vínculo/ambíguo) e alerta por e-mail (`lib/resend-email.js`) quando cresce o número de contas com erro (janela 6 h) ou o webhook fica `CMV_ALERTA_WEBHOOK_HORAS` sem chegar depois de ter chegado alguma vez.
- **FR-008** CSS do Chat Externo conforme US4, conferido por `conferir_seletores.py` (exit 0).
- **FR-009** Logs sem PII: só `operacao`, `codigo`, `status`, contagens e ids internos.
- **FR-010** Acessibilidade WCAG 2.1 AA no card e na tela do hub (decisão 10).

### Textos (literais)

| Onde | Texto |
|---|---|
| Card do app — título | Fale com a Movee |
| Card do app — subtítulo | Converse com as equipes da Movee (D2) |
| Push — título | Nova resposta no chat |
| Push — corpo | A equipe da Movee respondeu. Abra o chat para ver. (D1 resolvido: `link='/chat'`) |
| Hub — título da tela | Chat do app |
| Hub — rótulo da saudação | Saudação ao abrir a conversa |
| Hub — CMV recusou | O Chat Master Veloz recusou a alteração. Nada foi gravado. |
| Hub — CMV fora | Não foi possível falar com o Chat Master Veloz agora. Os setores abaixo são os últimos gravados. |
| Hub — salvo | Setores do chat atualizados. |

## Success Criteria

- **SC-001** Conta nova com telefone tem contato no CMV em ≤ 60 s (tick de 30 s + 1 conta/s), sem duplicata em 2 ciclos.
- **SC-002** 1.000 avisos repetidos (mesmo `eventoId`) → 1 push; resposta de atendente → push enfileirado em ≤ 1 s após o aviso.
- **SC-003** Assinatura errada nunca grava (controle negativo da guarda `G-WEBHOOK-AUTH` derruba o teste).
- **SC-004** `conferir_seletores.py` exit 0 e todo seletor do CSS começa por `.custom-css-chat-app[data-canal-estado]` (grep).
- **SC-005** Nenhum CPF, telefone ou token em log, evidência ou resposta (varredura do diff e dos logs dos testes).

## Riscos aceitos (vão ao PR)

- Telefone digitado na página não é verificado (decisão 15).
- Token da Empresa na configuração do serviço, só para conferir assinatura (decisão 16).
- Formatos de resposta não documentados (L5) e casamento do contato pela entrada (L3), conferidos no teste do operador.

## DECISAO-PENDENTE (produto — não decididas; o plano usa o padrão indicado até o operador responder)

- **D1 (resolvido, dec-051: o push grava `link='/chat'`; o app tem `/chat`, que redireciona ao Chat Externo; ver ponto aberto do `sw.ts` em tasks D1)** Toque no push abre o detalhe do aviso (padrão, zero código no service worker) **ou** abre direto o chat (mexe em `sw.ts`, worker de push e 3 allowlists de link)? Texto do corpo do push.
- **D2** Subtítulo do card.
- **D3** Telefone de mais de uma conta: sem push (padrão) ou push para todas?
- **D4** Se a tela de entrada `e=` não tiver `data-canal-estado` (L6), aceitar escopo `.custom-css-chat-app .custom-css-chat-entrada` sem o atributo só para o cartão de entrada?
