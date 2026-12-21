# Chat do motorista — um contato e um atendimento por motorista (17/12/2026)

Pedido do operador (17/12): o mesmo motorista aparece como vários contatos no CMV; deve haver **um contato**,
com o setor gerenciado pelo `queueId` do ticket, gerenciável no app, no CMV e no hub. Pilares: deduplicação,
segurança, performance, escalabilidade. Análise de 3 especialistas (CMV, banco/backend, app/hub), conferida no código.

## Causa (medida)

Há **duas** fontes de contato, não uma:

1. **Uma entrada por conta×setor.** `ChatMotoristaConversa` tem `UNIQUE(conta, setor)` (0138:37). Cada setor novo
   faz uma entrada pública **sem telefone** (`cmv-client.js` `abrirConversaCanal`, R1 do #368), e a doc do CMV diz:
   "Sem telefone: a conversa entra num contato novo" (artigo *Chat Externo*). É o print de 17/12: `client_213550423`
   e `client_706830465`, um por setor.
2. **A outbox de contatos** (`lib/cmv-contato-sync.js:37-49`) cria/atualiza, para ~968 contas, um contato **com
   telefone** chamado "Nome — CPF …". A entrada sem telefone nunca cai nele.

Logo: só trocar para um canal por conta deixa **2 contatos** por motorista com telefone (outbox + chat). Para chegar a
1, a entrada precisa cair no contato da outbox (D1).

Achado lateral: a tela "Chat do app" grava o **primeiro setor** da lista na conexão 161 (`hub-chat-app.js:140`) — hoje
Financeiro. Por isso toda reabertura passa pelo Financeiro (`troca fila=6 origem=chatbot`) antes de o refix do #369
corrigir. Corrida real.

## Doc do CMV (fatos)

- Nenhum parâmetro da entrada reaproveita contato sem telefone (nem `contactId`, `externalId`, e-mail, CPF). Com
  telefone, "a conversa entra nesse mesmo contato, com o nome que está no cadastro" (*Chat Externo*).
- `createTicketAPI` em Chat Externo → `400 ERR_CHAT_EXTERNO_SO_PELA_PAGINA` (*API Criar Ticket*).
- "Novo ticket ao reabrir" desligado: a mensagem reabre **o mesmo ticket**, com protocolo novo (*Chat Externo*).
- `updateAPI` só muda o que vier no payload; a troca é avisada no webhook com origem `api` (*API Atualizar Ticket*).
  **Não documentado:** o que acontece com o atendente ao trocar `queueId` de ticket em atendimento, e se mexer num
  ticket encerrado o reabre.
- Excluir contato apaga todos os atendimentos dele (*Excluir contato*). Renomear é seguro (`/api/contact/update`).

## Desenho

1. **Um canal (c/h) por conta.** Migration 0144 na mesma tabela: `arquivada_em`, `UNIQUE(conta) WHERE arquivada_em IS
   NULL`, `setor_id` = setor atual. Linhas antigas: uma canônica por conta (ticket válido mais recente), as outras
   arquivadas, nunca apagadas (`pg_dump -t` antes). Não lidas somadas na canônica. Banco forward-only; rollback = imagem.
2. **Trocar setor = `updateAPI {ticketId, queueId}`** numa função única em `chat-conversa-abrir.js`, usada pelo app e
   pelo hub, sob trava por conta; a intenção (`setor_id`) é gravada antes do `updateAPI`, e o refix do webhook passa a
   reaplicar a intenção, não o setor velho.
   | Ticket | Ação |
   |---|---|
   | mesmo setor | nada (0 chamadas) |
   | encerrado | grava a intenção; o refix aplica quando o motorista escreve (ou `updateAPI`, se D3 provar seguro) |
   | aguardando em outro setor | `updateAPI` |
   | em atendimento em outro setor | **D2** |
3. **Transferência feita no painel do CMV** (origem `painel`) passa a atualizar o `setor_id` do hub, senão o próximo
   refix desfaria a transferência de uma pessoa.
4. **Conexão 161 sem setor de entrada** (a tela do hub deixa de gravar o 1º setor), para acabar com a corrida do
   chatbot — depende de teste: confirmar que sem setor o CMV não mostra menu.
5. **"Encerrar ao abrir"** só na primeira entrada da conta.
6. **Contatos duplicados que já existem** (medido: 2 sobrando, 30 dias): renomear com sufixo "(antigo)", nunca excluir.

## Chamadas ao CMV

| Caso | Hoje | Depois |
|---|---|---|
| 1º toque da conta | entrada + config + updateAPI + finish | igual |
| 1º toque num setor novo | **entrada** + config + updateAPI + finish | config + updateAPI (sem entrada) |
| mesmo setor | 0 | 0 |

Entradas (limite 5/min/IP) caem de contas×setores para contas.

## App e hub (mínimo)

- App: a lista de setores fica; tocar define o setor e abre a mesma conversa. Não lidas só no setor atual. Texto novo
  "Conversa aberta aqui" no setor atual (hoje o setor atual não aparece em lugar nenhum do app). Push `/chat?setor=N`
  mantido.
- Hub: o diálogo "Chamar motorista" troca o setor e diz "Atendimento nº X movido de A para B"; o selo "Conversa já
  aberta" sai (seria sempre verdadeiro). Ver atendente e histórico fica no CMV.

## Rodada 2 (17/12) — identificador sem depender do telefone

Operador: nem todo cadastro tem telefone; avaliar (A) guardar o link c/h por motorista e trocar o `queueId`, ou (B) uma
conexão Chat Externo por setor. D2 decidido: **ticket em atendimento com outro setor não é movido**.

| | (A) canal por conta | (B) conexão por setor |
|---|---|---|
| Contatos, sem celular | 1 | 1 por conexão (3 hoje) |
| Contatos, com celular | 2 (worker + chat); **1** se a entrada usar o telefone quando seguro | 1 por conexão + worker |
| Entradas (5/min/IP, backend sai de 1 IP) | 1 por conta, na vida | 1 por conta×conexão |
| Segredos/rito | nada novo | token + entrada por conexão; setor novo = `service update` |
| Histórico entre setores | 1 ticket; separado pela opção do CMV abaixo | separado por conexão |

(B) multiplica contatos e segredos e não resolve o pedido. **Recomendado: (A)**, com:

1. **Identificador = a linha da conta no hub** (`c`, `h`, `ticket_id`), uma ativa por conta, com ou sem telefone.
2. **Entrada com telefone só quando seguro:** a conta já tem contato do worker (`sincronizado`) **e** o telefone é
   único entre as contas ativas (mesmo critério `count=1` do push, 0138:278-287). Assim cai no contato "Nome — CPF" do
   worker → 1 contato. Caso contrário, entra sem telefone → 1 contato (o do chat).
   Brecha: conta que entrou sem telefone e ganha telefone depois gera um 2º contato pelo worker; fechar exige o
   `contactId` da conversa (não documentado — testar).
3. **Worker de contatos fica** (mantém o nome atualizado e faz limpeza do webhook e os alertas, `cmv-contato-sync.js:149-154`).
4. **Histórico:** o CMV já tem **Configurações › Opções › Atendimento › Transferências › Modo de Transferência**:
   "Com Histórico" ou "Sem Histórico de Outros Setores" (artigo *Transferências em Configurações*). É chave da empresa
   inteira. Falta provar que vale para a troca via `updateAPI`.
5. Rollback do banco: além da imagem, apagar o índice único por conta (DDL pronto antes de aplicar).

### Testes no CMV real antes de codar (~10 min, conta de teste)

1. Entrada com o telefone de um contato "Nome — CPF" existente: não nasce `client_*`?
2. `updateAPI` de setor com o ticket aguardando: mesmo nº, nota de transferência aparece?
3. Idem com o ticket em atendimento: o atendente fica ou sai?
4. Idem com o ticket encerrado: reabre? muda protocolo?
5. Com "Sem Histórico de Outros Setores", um usuário só do setor de destino vê as mensagens do setor anterior?
6. Mover para o Super Entregador (83, tem fluxo 6 ligado): o fluxo dispara?
7. Conexão 161 sem setor de entrada: nova entrada mostra menu?

## Decisões do operador

- **D1 — contato único de verdade.** (i) entrar **com o telefone** do cadastro quando a outbox já sincronizou a conta
  (cai no contato "Nome — CPF" da outbox; sem telefone válido, segue sem telefone); (ii) pedir ao CMV a entrada
  autenticada com `contactId`; (iii) aceitar 2 contatos (outbox + chat).
- **D2 — ticket em atendimento com outro setor:** recusar a troca (recomendado) ou mover.
- **D3 — testes no CMV real antes de codar:** `updateAPI` em ticket encerrado; `updateAPI` em ticket em atendimento
  (o atendente fica?); conexão sem setor de entrada (aparece menu?).
- **D4 — histórico único:** a equipe de um setor vê o que o motorista conversou com outro setor (inverte a V2).

## Testes no CMV real (17/12, atendimento de teste 177167, updateAPI pelo cliente do backend)

| # | Teste | Resultado |
|---|---|---|
| 4 | updateAPI `queueId` num ticket **encerrado** | 200; continua `closed`, setor trocado (9). **Não reabre.** |
| — | updateAPI `status: pending` no encerrado | 200; volta para Aguardando, **mesmo id e mesmo protocolo** (1674495) |
| 2 | updateAPI `queueId` num ticket **Aguardando** (9 → 83, com nota) | 200; mesmo id, mesmo protocolo, setor 83, sem atendente; webhook `troca fila=83 origem=api` |
| 6 | mover para o setor 83 (tem fluxo ligado) | nenhuma mensagem enviada ao motorista: o fluxo não disparou na troca pela API |
| 3 | ticket em atendimento | **dispensado**: D2 = não mover |
| 1, 5, 7 | telefone existente / modo de transferência / conexão sem setor de entrada | pendentes, dependem do operador |

Obs.: 1 chamada falhou com `CMV_INDISPONIVEL` (sem resposta) e passou na repetição: a troca de setor precisa tolerar falha transitória (o refix na volta do motorista já cobre).

**D4 decidido (17/12):** Modo de Transferência = "Sem Histórico de Outros Setores" (configuração da empresa no CMV, aplicada pelo operador). D1 = caminho A. Atendimento de teste 177167 encerrado após os testes.

**Teste 5 (17/12): PASSOU.** Com "Sem Histórico de Outros Setores" ligado, mensagem do motorista que chegou com o ticket no setor 83 e transferência pela API (updateAPI queueId 9) → usuário de perfil `user` só do Operacional NÃO vê a mensagem; vê a nota de transferência. Admin vê tudo (perfil admin ignora o modo).
Achado: a 1ª mensagem de uma reabertura passa pelo setor de entrada da conexão (Financeiro, via chatbot) antes do refix; essa mensagem fica visível ao Financeiro mesmo com "Sem Histórico". Tirar o setor de entrada da conexão 161 (teste 7) deixa de ser opcional se o histórico por setor importa.

## Trava contra atendimento que "some" da tela (17/12, especialistas CMV + backend)

Fonte do estado: `GET /api/tickets/{ticketId}` (API Obter um Ticket, selo Todas), lido ANTES de qualquer troca. Medido 17/12 no 177167: 200, `status/userId/queueId` corretos com o CMV_CHAT_TOKEN. Sem espelho no hub (webhook é ao-menos-uma-vez e sem ordem: espelho serve para exibir, não para travar).

| Estado lido | App troca setor | Hub "Chamar motorista" | Refix do webhook |
|---|---|---|---|
| já no setor pedido | nada | nada (devolve o ticket) | nada |
| `open` | não move (D2): "Sua conversa está com a equipe X" | 409 ATENDIMENTO_EM_OUTRA_EQUIPE | não move |
| `pending` com `userId` (Aguardando com dono) | não move | 409 | não move |
| `pending` sem dono, outro setor | **D5 (operador)** | **D5** | move (só chega aqui ticket recém-reaberto sem setor) |
| `closed` | updateAPI queueId (teste 4: segue encerrado) — **só se nenhum setor usa "Retornar ao mesmo atendente"**; senão só intenção | idem | — |
| GET falhou | não move (fail-closed) | 503 | não move, loga |

Corrida local (app × hub na mesma conta): reserva por conta da 0144. Corrida residual GET→updateAPI só no refix (~1 RTT): medir com log `corrida=movido_com_dono`, sem reverter sozinho (laço).
Refix hoje (caminhos flag/trocaAutomatica) ignora status: passa a exigir `pending` sem dono pelo GET.
Achado 17/12: setor Super Entregador (83) tem 1 usuária (Jaqueline, admin); conexão 161 agora sem setor de entrada e sem saudação (rollback: setor 6 + saudação "Seja bem vindo. \nComo podemos te ajudar?").

**Decidido (17/12):** D5 = NÃO mover ticket Aguardando sem dono em outro setor (app avisa "Sua conversa está aguardando a equipe X"; hub recusa com 409). "Retornar ao mesmo atendente" está DESLIGADO nos setores 6/9/83 e deve permanecer assim → encerrado pode ter o setor trocado por updateAPI (teste 4). Regra final de troca: só `closed`, ou ticket no setor pedido (nada a fazer); `open`, `pending` (com ou sem dono) em outro setor = não move. Refix do webhook: só `pending` sem setor (reabertura).

## 20/12 — "Chamar motorista" deixa o atendimento em Aguardando

**Pedido do operador:** quando a equipe chama pelo hub, o atendimento deve aparecer em **Aguardando** no setor escolhido, para alguém aceitar e escrever. Antes, toda entrada nova era encerrada (R2), e a equipe precisava clicar em Reabrir.

- **Hub (`equipe`):** entrada nova não é encerrada. O `updateAPI` leva `status:'pending'`, `userId:null` e a nota fixa na MESMA chamada da fixação do setor. Um ticket encerrado, no setor ou movido para ele, reabre do mesmo jeito. Aguardando ou em atendimento no próprio setor: nada muda (só o GET), e a resposta diz `emAtendimento`.
- **App do motorista:** sem mudança. A entrada segue encerrada, e a troca de encerrado segue encerrada.
- **Consequência da trava D5:** enquanto ninguém aceita, o ticket fica em Aguardando sem dono no setor chamado. Outro setor (hub ou app) recebe a recusa `aguardando` até a equipe aceitar e encerrar.
- **Chamadas ao CMV por clique no hub:** entrada nova caiu de 4 para 3. Conversa existente: 1 GET, mais 1 `updateAPI` só quando reabre ou move.
- **Janela conhecida (ms):** entre o GET e o `updateAPI`, um aceite seria desfeito pelo `userId:null`. O webhook mede (`corrida=movido_com_dono`).
