# Feature Specification: Chat do motorista com os setores da operação

**Feature**: `chat-motorista`
**Created**: 2026-12-07
**Status**: Draft
**Fonte de verdade**: [`docs/plans/chat-motorista/PLANO.md`](../../plans/chat-motorista/PLANO.md) — decisões de produto aprovadas pelo operador em 2026-12-07 (não reabrir).
**Protótipo aprovado** (app + hub): https://claude.ai/artifact/77cbaDwKGD8NNiY7ebasDe

## Contexto

O motorista do grupo Movee hoje não tem um canal oficial, dentro do app, para falar com as equipes
(Cadastro, Financeiro, Operacional…). A equipe já trabalha na plataforma de atendimento **Chat Master
Veloz (CMV)**. Esta feature liga as duas pontas: o motorista escolhe **com qual setor** quer falar e
conversa pelo app; a equipe responde pela tela de atendimentos do CMV, sem trocar de ferramenta.

Os setores não são fixos: vêm do CMV e um responsável no hub escolhe quais aparecem no app. Todo
motorista cadastrado ganha automaticamente o seu canal (contato) no CMV, identificado por nome completo
e CPF, para que a equipe saiba com quem está falando.

**Pilares pétreos do operador** — toda decisão desta feature é julgada por: **deduplicação de código,
segurança, escalabilidade e performance**. Um requisito que fira um deles bloqueia a entrega.

**Atores**

| Ator | Papel |
|---|---|
| Motorista | Usuário do app motorista (exclusivo do grupo Movee). Conversa com os setores. |
| Atendente da equipe | Usuário do CMV. Responde pela tela de atendimentos do CMV (fora deste sistema). |
| Responsável pela configuração | Usuário do hub com a permissão de configurar o chat do app. |
| Plataforma CMV | Sistema externo: fonte dos setores e dos horários; recebe contatos, atendimentos e mensagens; avisa as respostas. |

## Clarifications

### Session 2026-12-07

- Q: Como o plan deve tratar o contrato com o CMV (FR-036) enquanto a documentação oficial não for
  fornecida? → A: O plan define uma **porta interna de integração** no ponto único do FR-035
  (`lib/cmv-client.js`), com operações e DTOs próprios do sistema (listar setores com horário,
  garantir contato, abrir/continuar atendimento num setor, enviar texto/imagem, normalizar eventos de
  resposta/encerramento/alteração de setor), testada contra um **simulador do CMV**. Nenhum endpoint,
  campo de payload ou formato de evento do CMV é inventado: o mapeamento para a API real fica marcado
  **"a confirmar"** e é preenchido só dentro do adaptador, sem mudar banco, fila, hub ou app. A
  documentação oficial da API do CMV (canal API/WebChat) vira bloqueio humano **apenas** quando a
  tarefa do adaptador real for executada (dec-011).

### Decisões do operador após o checklist (2026-12-07, PLANO.md decisões 6–11)

Registradas como decisões, não perguntas: compressão da foto no aparelho e teto de 2 GB (FR-013,
FR-048); webhook com HMAC se o CMV oferecer, senão segredo fixo com risco aceito no PR (FR-050);
cliente antigo do CMV no `server.js` fora desta entrega; monitoração com painel, logs sem PII e alerta
por e-mail (FR-047); WCAG 2.1 AA (FR-046); tipo de conexão do CMV a confirmar com a documentação
(requisito: canal de API que mantém a tela própria aprovada, não widget WebChat — FR-036). As lacunas
técnicas do checklist foram fechadas pelo agente (FR-011, FR-043–FR-045, FR-049, SC-005; detalhe e
racional em `tasks.md`).

### Realinhamento à documentação oficial do CMV (2026-12-07, PLANO.md decisões 11–12)

A documentação oficial existe (skill `cmv-api`, artigos citados por caminho relativo a
`references/docs/`) e substitui o "a confirmar" genérico. Fatos com fonte:

| Fato | Fonte |
|---|---|
| Chat Externo e WebChat são telas da plataforma; a API do Chat Externo só envia **para** o cliente, por `ticketId` | `api/api-chat-externo-mensagem-de-texto.md`; `references/mapa-da-api.md` linha 94 |
| Criar ticket por API numa conexão de Chat Externo → `400 ERR_CHAT_EXTERNO_SO_PELA_PAGINA` | `api/api-criar-ticket.md` |
| Contato: `POST /api/contacts` (`name`, `number`, `cpfcnpj`, `extraInfo[{name,value}]`…) e `POST /api/contact/update` (por `id`; campo não enviado fica como está); a **resposta** de criar não está documentada; busca só por telefone (`GET /api/contacts/single`) | `api/api-criar-contato.md`, `api/api-atualizar-contato.md`, `api/api-obter-um-contato.md` |
| Setores: `GET /api/company/queues`, sem formato de resposta documentado | `api/api-listar-setores-da-empresa.md` |
| Webhook da Conexão: `acao`, `chamadoId`, `queueId`, `fromMe` (direção), `eventoId` (descartar repetido), `sequencia` (detectar perda), `enviadoEm`, `origemDoEvento`, `mensagem{id,body,mediaType,mediaUrl,userId}`, `ticketData`; `open`/`closed`; o corpo carrega o **Token da Conexão** (`token_origin`, `connection_token`, `ticketData.whatsapp.token`) | `api/webhooks-da-conexao.md` |
| **O Webhook da Conexão é assinado**: "Com o Token da Empresa gerado, cada aviso leva o cabeçalho `X-Assinatura-Conexao`: `sha256=` e o HMAC-SHA256 do corpo, com o Token da Empresa como chave" | `api/api-listar-entregas-do-webhook-da-conexao.md` |
| Aviso perdido é rebuscado por até 7 dias: `GET /api/webhook-da-conexao/entregas?destino=&desde=&limite=` | idem |
| Gerar ou revogar o Token da Empresa derruba o anterior **na hora**; ele vale pela empresa inteira | `recursos/token-da-empresa-em-configuracoes.md` |
| Não há aviso de alteração de cadastro de Setor (nome/cor/horário) no Webhook da Conexão nem no do Setor | `api/webhooks-da-conexao.md`, `api/webhook-de-setor.md` (ausência) |

Consequências fechadas (técnicas): (1) a conversa entra pela **API do lado do cliente** proposta em
`docs/plans/chat-motorista/CONTRATO-API-CMV-CLIENTE.md` — aguarda entrega do CMV, e só o adaptador
real (FASE 10) depende dela; (2) a identidade do motorista no CMV é a **chave externa**
`conta-motorista-<id>` (telefone fora do caminho); (3) a idempotência do envio usa a
`chaveIdempotencia` do contrato; (4) o webhook é autenticado por **HMAC** do corpo
(`X-Assinatura-Conexao`), com chave atual + anterior (FR-050 deixa de ter o ramo "segredo fixo");
(5) o contato é criado no cadastro por `POST /api/contacts` documentado, com `name` =
"Nome Completo — CPF 123.456.789-00" e `cpfcnpj` em campo próprio; (6) o cache de setores se
renova só pelo TTL de 60 s e pela tela do hub (não existe evento de setor).

## User Scenarios & Testing

### User Story 1 - Motorista conversa com um setor pelo app (Priority: P1)

O motorista toca em "Fale com a Movee", vê os setores disponíveis (nome, cor e se atende agora ou
quando abre), escolhe um, escreve a mensagem (e, se quiser, anexa uma foto) e envia. A mensagem chega
como atendimento naquele setor do CMV. Quando a equipe responde, a resposta aparece na conversa do app
e o motorista recebe uma notificação. O motorista vê a lista das suas conversas, com prévia da última
mensagem e indicação de não lidas, e retoma qualquer uma.

**Why this priority**: é o valor central da feature — sem a conversa, nada mais importa. Sozinha (com
os setores habilitados diretamente na base e canais criados sob demanda), já entrega um canal oficial
motorista↔equipe.

**Independent Test**: com um setor habilitado e o CMV simulado, um motorista autenticado envia texto e
foto a esse setor; a simulação do CMV registra o atendimento no setor correto; uma resposta simulada
da equipe aparece na conversa do app em até 15 s com a tela aberta, e gera uma notificação.

**Acceptance Scenarios**:

1. **Given** um motorista autenticado e ao menos um setor habilitado, **When** ele abre "Fale com a
   Movee", **Then** vê apenas os setores habilitados, cada um com nome, cor e situação de horário
   ("Atende agora", "Atende até 18h", "Abre seg. às 8h"), calculada no fuso de São Paulo.
2. **Given** o motorista escolheu um setor, **When** envia uma mensagem de texto, **Then** a mensagem
   aparece na conversa como enviada e um atendimento é aberto (ou continuado) naquele setor do CMV,
   identificado pelo canal do motorista.
3. **Given** uma conversa aberta, **When** a equipe responde pelo CMV, **Then** a resposta aparece na
   conversa do app com o nome do atendente e o horário, e o motorista recebe uma notificação push.
4. **Given** o motorista anexa uma imagem dentro do tipo e tamanho permitidos, **When** envia, **Then**
   a foto chega ao atendimento do setor e aparece na conversa do app.
5. **Given** o setor escolhido está fora do horário, **When** o motorista abre a conversa, **Then** vê o
   aviso "Essa equipe está fora do horário agora. Pode mandar: a mensagem fica guardada e você recebe
   uma notificação quando responderem." e pode enviar normalmente.
6. **Given** o atendimento foi encerrado pela equipe, **When** o motorista volta a escrever naquela
   conversa, **Then** um novo atendimento é aberto no mesmo setor e a conversa mostra "Novo atendimento
   aberto com <setor>".
7. **Given** o motorista tem conversas com vários setores, **When** abre a lista de conversas, **Then**
   vê uma linha por setor com a prévia da última mensagem, o horário e o número de mensagens não lidas.

---

### User Story 2 - Responsável escolhe no hub quais setores aparecem no app (Priority: P2)

Na tela **Chat do app** do hub, o responsável vê todos os setores do CMV ao vivo (nome, cor, horário,
número de atendentes) e liga ou desliga a chave "Aparece no app" de cada um. Setor recém-criado no CMV
aparece marcado como **Novo** e começa **oculto**. As alterações só valem ao salvar ("Salvar N
alterações" / "Descartar"), e cada alteração fica auditada.

**Why this priority**: sem esta tela, os setores internos (ex.: Envio_XML, Super Entregador) vazariam
para o motorista, ou a lista ficaria fixa. É a governança da US1; pode ser testada sozinha, sem nenhuma
conversa existir.

**Independent Test**: com o CMV simulado devolvendo 6 setores, um usuário com a permissão liga 3 e
salva; o app passa a listar exatamente esses 3; a trilha de auditoria registra quem ligou o quê e
quando; um usuário sem a permissão não consegue ver nem salvar a tela.

**Acceptance Scenarios**:

1. **Given** um usuário com a permissão de configurar o chat do app, **When** abre a tela Chat do app,
   **Then** vê todos os setores do CMV com nome, cor, horário, número de atendentes, a chave de cada um
   e o resumo "N de M aparecem no app".
2. **Given** um setor foi criado no CMV depois da última configuração, **When** a tela carrega, **Then**
   esse setor aparece com o selo **Novo** e a chave **desligada**, e não aparece no app.
3. **Given** o responsável mudou chaves sem salvar, **When** toca "Descartar", **Then** a tela volta ao
   estado salvo e nada muda no app.
4. **Given** o responsável salvou alterações, **When** um motorista abre a lista de setores, **Then** a
   nova seleção vale em até 60 s, e a auditoria registra usuário, data/hora e cada setor ligado ou
   desligado.
5. **Given** nenhum setor está ligado, **When** o responsável salva, **Then** a tela avisa "Nenhum setor
   ligado: o botão "Fale com a Movee" some do app" e o app deixa de exibir o botão.
6. **Given** um usuário sem a permissão, **When** tenta abrir a tela ou salvar por chamada direta,
   **Then** o acesso é negado.
7. **Given** um setor foi renomeado ou teve o horário alterado no CMV, **When** o app ou a tela do hub
   recarregam, **Then** o novo nome/horário aparece em até 60 s, inclusive nas conversas antigas daquele
   setor.

---

### User Story 3 - Todo motorista ganha o seu canal no CMV no cadastro (Priority: P3)

Assim que uma conta de motorista nasce no hub — por qualquer um dos caminhos de cadastro existentes —
o sistema cria, de forma assíncrona e confiável, o contato desse motorista no CMV com o nome
`Nome Completo — CPF 123.456.789-00` (ou `Nome Completo — CPF pendente` quando o CPF ainda não foi
gravado, corrigido automaticamente quando o CPF chegar). A tela Chat do app mostra a situação dos
canais: com canal criado, na fila, com erro e com CPF pendente.

**Why this priority**: garante que a equipe identifique o motorista em todo atendimento e prepara o
canal antes da primeira mensagem. A US1 funciona sem ela (o canal pode ser garantido no primeiro envio),
por isso P3; mas ela é obrigatória para a v1.

**Independent Test**: criar contas de motorista pelos diferentes caminhos de cadastro (inclusive os que
só existem no banco), com o CMV simulado; todas resultam em exatamente um contato no CMV com o nome no
formato acima; gravar o CPF de uma conta "CPF pendente" atualiza o nome do contato; o painel do hub
reflete as contagens.

**Acceptance Scenarios**:

1. **Given** uma conta de motorista acaba de ser criada (por qualquer caminho), **When** o processamento
   de canais roda, **Then** existe exatamente um contato no CMV para essa conta, com nome completo e CPF
   formatado.
2. **Given** a conta não tem CPF gravado, **When** o contato é criado, **Then** o nome fica `Nome
   Completo — CPF pendente`; **When** o CPF é gravado depois, **Then** o nome do contato é atualizado.
3. **Given** o nome do motorista muda, **When** o processamento roda, **Then** o nome do contato no CMV
   é atualizado.
4. **Given** o CMV está indisponível, **When** o processamento tenta criar o contato, **Then** a
   tentativa é refeita com espera crescente e, após o limite de tentativas, a conta fica marcada "com
   erro" e visível no painel do hub, sem bloquear as demais.
5. **Given** o processamento roda em mais de uma instância ao mesmo tempo, **When** processam a fila,
   **Then** nenhum contato é criado em duplicidade.
6. **Given** contas que já existiam antes da feature, **When** a carga inicial é disparada pelo
   operador, **Then** cada conta entra na fila uma única vez e é processada em ritmo limitado.
7. **Given** um usuário com a permissão abre a tela Chat do app, **When** a seção "Canal de cada
   motorista no Chat Master Veloz" carrega, **Then** vê as contagens "Com canal criado", "Na fila para
   criar", "Com erro" e "CPF pendente" — nunca o CPF de ninguém.

---

### Edge Cases

- **Setor forjado**: o motorista envia mensagem para um setor que não está habilitado (ou não existe)
  manipulando a requisição → o envio é recusado; nada chega ao CMV.
- **Setor desligado com conversa existente**: o histórico continua visível ao motorista; novos envios
  para aquele setor são recusados com a mensagem "Essa equipe não atende mais pelo app"; respostas da
  equipe a um atendimento já aberto continuam chegando.
- **Setor apagado no CMV**: conversas antigas exibem o nome genérico "Equipe indisponível"; não é
  possível enviar.
- **CMV fora do ar ao listar setores**: o app e o hub continuam com a última lista válida obtida; o hub
  mostra há quanto tempo a lista foi atualizada. Sem nenhuma lista válida ainda, o app mostra "Não foi
  possível carregar as equipes agora. Tente de novo em instantes."
- **CMV fora do ar ao enviar**: o envio falha com "Não foi possível enviar agora. Tente de novo." e o
  texto/foto continua no campo de escrita — nada se perde silenciosamente nem é exibido como enviado.
- **Muitos motoristas abrindo a lista ao mesmo tempo**: no máximo uma consulta de setores ao CMV por
  instância por minuto; requisições simultâneas compartilham a mesma consulta em andamento.
- **Motorista sem canal ainda** (fila pendente ou com erro) envia a primeira mensagem → o canal é
  garantido antes de abrir o atendimento, sem criar contato duplicado.
- **Webhook repetido** (mesma resposta entregue duas vezes pelo CMV) → a mensagem aparece uma única vez
  e uma única notificação é enviada.
- **Webhook sem assinatura válida** ou com corpo malformado → recusado, sem gravar nada e sem revelar o
  motivo detalhado ao chamador.
- **Webhook de atendimento/contato desconhecido** → descartado e registrado (sem dados pessoais), sem
  erro para o CMV que provoque reenvio infinito.
- **Foto fora do padrão** (tipo não-imagem, arquivo disfarçado de imagem, acima do tamanho) → recusada
  com mensagem clara; o tipo é conferido pelo conteúdo, não pela extensão.
- **Abuso de envio** (motorista acima do limite de mensagens por minuto) → envio recusado
  temporariamente com "Você enviou muitas mensagens seguidas. Aguarde um instante.".
- **Texto vazio ou acima do limite** → botão de enviar desabilitado no app e recusa no servidor.
- **CPF nos registros**: nenhum log, resposta ao app, resposta ao hub, mensagem de erro ou trilha de
  auditoria contém CPF.
- **Conta de motorista desativada**: não pode enviar mensagens (sessão do app já recusa); respostas a
  atendimentos já abertos continuam gravadas, mas sem push (FR-049); o contato no CMV não é apagado na v1.
- **Motorista abre a conversa em dois aparelhos**: ambos veem as mesmas mensagens (o histórico é do
  servidor, não do aparelho).

## Requirements

### Functional Requirements

**Setores e configuração (US2)**

- **FR-001**: O sistema MUST obter a lista de setores (identificador, nome, cor e horário de
  atendimento por dia) exclusivamente do CMV, sem lista de setores fixa no código.
- **FR-002**: O sistema MUST guardar, por setor, apenas o identificador do setor no CMV e a chave
  "aparece no app"; nome, cor e horário MUST ser sempre os do CMV.
- **FR-003**: Setor presente no CMV e ainda não configurado no hub MUST ser tratado como **oculto** no
  app e exibido como **Novo** na tela do hub até ser salvo pela primeira vez.
- **FR-004**: A tela **Chat do app no hub** MUST exigir uma permissão própria de configuração do chat do app;
  leitura e gravação sem essa permissão MUST ser negadas no servidor.
- **FR-005**: Cada gravação da configuração MUST registrar auditoria com usuário, data/hora e, por
  setor alterado, o estado anterior e o novo.
- **FR-006**: Alterações de configuração e de nome/cor/horário no CMV MUST refletir no app em até 60 s.
- **FR-007**: A situação de horário de cada setor ("Atende agora", "Atende até <hora>", "Atende 24h",
  "Abre <dia> às <hora>") MUST ser calculada no servidor, no fuso de São Paulo.
- **FR-008**: O sistema MUST reaproveitar uma única consulta de setores ao CMV por instância por janela
  de 60 s, compartilhando a consulta em andamento entre requisições simultâneas e servindo a última
  lista válida quando o CMV falhar.
- **FR-009**: Com nenhum setor habilitado, o app MUST ocultar o ponto de entrada "Fale com a Movee".

**Conversa (US1)**

- **FR-010**: O motorista MUST ser identificado exclusivamente pela sua sessão autenticada; nenhum
  identificador de motorista, contato ou atendimento vindo do app MUST ser aceito como prova de
  identidade.
- **FR-011**: O sistema MUST recusar envio para setor que não esteja na lista de setores habilitados no
  momento do envio. A chave "aparece no app" é conferida **no banco a cada envio** (desligar vale na
  hora em todas as instâncias); a existência do setor no CMV vem da lista em cache (≤ 60 s).
- **FR-012**: O motorista MUST poder enviar mensagens de texto de 1 a 2.000 caracteres.
- **FR-013**: O motorista MUST poder enviar uma imagem por mensagem (JPEG, PNG ou WebP, até 5 MB),
  com tipo verificado pelo conteúdo do arquivo no servidor; outros tipos (áudio, vídeo, documento) MUST
  ser recusados. O app MUST comprimir a foto no próprio aparelho antes de enviar (lado maior ≤ 1600 px,
  alvo ≤ 300 KB, re-codificação em JPEG que descarta metadados EXIF/localização), sem biblioteca nova
  (decisão 6 do PLANO).
- **FR-014**: O sistema MUST limitar o envio por motorista (padrão: 20 mensagens por minuto) e recusar o
  excedente com mensagem amigável.
- **FR-015**: Ao enviar, o sistema MUST abrir um atendimento no setor escolhido do CMV vinculado ao
  canal do motorista, ou continuar o atendimento aberto existente daquela conversa; se o atendimento
  anterior estiver encerrado, MUST abrir um novo e registrar o aviso "Novo atendimento aberto com
  <setor>".
- **FR-016**: O sistema MUST manter uma conversa por motorista e setor, com o histórico de mensagens
  (do motorista e da equipe), horário, autor exibível da equipe e situação de leitura do motorista.
- **FR-017**: A conversa MUST guardar o identificador do setor, nunca o nome; o nome exibido MUST vir
  sempre da lista atual de setores.
- **FR-018**: O sistema MUST receber as respostas da equipe por um canal de notificação do CMV
  (Webhook da Conexão) autenticado pela assinatura HMAC-SHA256 do corpo (`X-Assinatura-Conexao`,
  fonte em Clarifications/Realinhamento), recusando chamadas sem assinatura válida.
- **FR-019**: O recebimento de respostas MUST ser idempotente pelo identificador da mensagem no CMV
  (`mensagem.id` do aviso; nunca `mensagem.wid`, que a doc proíbe para isso): a mesma resposta entregue
  mais de uma vez MUST gerar uma única mensagem e uma única notificação. Só `fromMe: true` é resposta
  da equipe; `fromMe: false` é o eco do que o próprio motorista enviou e é descartado.
- **FR-020**: A cada resposta nova da equipe, o sistema MUST enviar notificação push ao motorista pela
  infraestrutura de avisos já existente.
- **FR-021**: Com a conversa aberta, o app MUST buscar mensagens novas incrementalmente (somente as
  posteriores à última recebida), a cada ~10 s, e parar de buscar quando a tela não estiver visível.
- **FR-022**: A lista de conversas MUST mostrar, por setor, a prévia da última mensagem, o horário e o
  número de mensagens não lidas; abrir a conversa MUST marcar as mensagens como lidas.
- **FR-023**: Quando o CMV informar o encerramento de um atendimento, a conversa MUST exibir "<atendente>
  encerrou em <data> às <hora>. Precisa de mais alguma coisa? É só escrever." e o campo de escrita
  MUST indicar "Escreva para abrir um novo atendimento".
- **FR-024**: Falha ao enviar MUST ser mostrada ao motorista, preservando o texto e a foto no campo de
  escrita; o app MUST nunca exibir como enviada uma mensagem que o servidor não confirmou.
- **FR-025**: Fora do horário do setor, o app MUST exibir o aviso de fora de horário e MUST permitir o
  envio.

**Canal do motorista no CMV (US3)**

- **FR-026**: Toda conta de motorista criada no hub, por **qualquer** caminho de cadastro (inclusive os
  que existem apenas no banco), MUST gerar automaticamente um pedido de criação de canal no CMV, sem que
  cada caminho de cadastro precise ser alterado individualmente.
- **FR-027**: Mudança do nome do motorista ou gravação/alteração do seu CPF MUST gerar pedido de
  atualização do canal; pedidos repetidos para a mesma conta MUST ser consolidados em um só pendente.
- **FR-028**: O nome do contato no CMV MUST seguir o formato `Nome Completo — CPF 123.456.789-00`, ou
  `Nome Completo — CPF pendente` quando não houver CPF gravado.
- **FR-029**: A criação de canal MUST ser idempotente: antes de criar, o sistema MUST localizar contato
  já existente da mesma conta e reutilizá-lo; o vínculo conta→contato MUST ser guardado e nunca exposto
  ao app.
- **FR-030**: O CPF MUST ser acessível apenas ao processamento de canais; MUST NOT ser exposto ao app,
  à interface do hub, a respostas de API, a mensagens de erro, à auditoria nem a logs.
- **FR-031**: Falhas de criação/atualização MUST ser refeitas com espera crescente; após 8 tentativas
  falhas, o pedido MUST ficar marcado "com erro", visível no hub, sem bloquear os demais pedidos.
- **FR-032**: A carga inicial das contas já existentes MUST enfileirar cada conta uma única vez e ser
  processada em ritmo limitado (padrão: no máximo 1 conta por segundo); o disparo em produção é ato do
  operador.
- **FR-033**: A tela **Chat do app no hub** MUST exibir as contagens de canais: com canal criado, na fila, com
  erro e com CPF pendente, além da idade do pedido mais antigo na fila e da hora do último aviso
  recebido do CMV (FR-047), com a frase "Criado sozinho a cada cadastro, com o nome completo e o CPF do
  motorista.".
- **FR-034**: Se o motorista enviar a primeira mensagem antes de o seu canal existir, o sistema MUST
  garantir o canal pelo mesmo processo de criação (sem caminho paralelo) antes de abrir o atendimento.

**Integração com o CMV (transversal)**

- **FR-035**: Toda comunicação com o CMV desta feature (setores, contatos, atendimentos, mensagens) MUST
  passar por um único ponto de integração, com endereço, credencial, tempo limite e tratamento de erro
  definidos em um só lugar; credenciais MUST existir apenas no servidor.
- **FR-036**: O contrato de cada operação com o CMV MUST citar a fonte: artigo da documentação
  oficial (skill `cmv-api`) para o que já existe — listar setores, criar/atualizar contato, formato,
  assinatura e reentrega do webhook — e `CONTRATO-API-CMV-CLIENTE.md` para o que depende da API nova
  — entregar mensagem e foto do cliente num setor, contato por chave externa, formato da lista de
  setores. O que depende do contrato fica marcado **"aguarda entrega do CMV"** dentro do adaptador
  real; banco, fila, hub, app, rotas internas, o normalizador de eventos e os testes com simulador
  avançam isolados. O adaptador real MUST NOT inventar endpoints, campos ou eventos.
- **FR-051**: A identidade do motorista no CMV MUST ser a chave externa estável `conta-motorista-<id>`
  (id de `ContaMotorista`), enviada no cadastro do contato e em cada entrega de mensagem; o telefone
  digitado não é verificado no Chat Externo e MUST NOT ser chave de roteamento.
- **FR-052**: Avisos do webhook perdidos (salto de `sequencia` ou recusa durante troca de chave)
  MUST ser recuperáveis pela listagem de entregas do CMV (7 dias), passando pelo mesmo caminho
  idempotente de gravação.
- **FR-037**: Erros do CMV MUST ser distinguidos entre regra de negócio (mensagem real propagada de
  forma amigável) e indisponibilidade (tempo esgotado, erro do servidor, sem resposta → "indisponível").

**Decisões de infraestrutura auditáveis**

- **FR-038-INFRA-SCHED**: O processamento da fila de canais MUST rodar continuamente em ciclo periódico
  dentro do backend (padrão: a cada 30 s, lotes de até 50 pedidos), sem agendador externo.
- **FR-039-INFRA-LOCK**: Com várias instâncias do backend, apenas uma MUST processar a fila de canais a
  cada ciclo (exclusão mútua no banco); as demais pulam o ciclo.
- **FR-040-INFRA-IDEMP**: Idempotência MUST valer para (a) o webhook, pela chave identificador da
  mensagem no CMV, sem expiração; (b) a criação de canal, pela chave identificador da conta.
- **FR-041-INFRA-KEY**: A chave HMAC do webhook MUST poder ser trocada sem perder respostas: durante a
  troca, a chave atual e a anterior são aceitas; como o CMV troca o Token da Empresa na hora, avisos
  recusados no intervalo são recuperados pelo FR-052.
- **FR-042-INFRA-REFRESH**: A credencial de acesso ao CMV é estática e configurada no servidor; não há
  renovação periódica nesta feature. Credencial recusada pelo CMV MUST ser tratada como
  indisponibilidade e registrada (sem expor a credencial).

**Requisitos fechados após o checklist (decisões 6–11 do PLANO e lacunas técnicas — tasks.md)**

- **FR-043**: O envio do app MUST carregar uma chave de idempotência gerada no aparelho por rascunho
  (reusada ao tentar de novo o mesmo rascunho). Reenvio de chave já confirmada devolve a mensagem já
  gravada sem nova chamada ao CMV; chave com envio em andamento há menos de 30 s é recusada com
  "Sua mensagem ainda está sendo enviada. Aguarde um instante."; a chave é repassada ao CMV como
  `chaveIdempotencia` (CONTRATO-API-CMV-CLIENTE.md §1, 24 h — aguarda entrega do CMV).
- **FR-044**: Se o CMV confirmar o envio e a gravação local falhar, o sistema MUST tentar gravar de novo
  (2 tentativas) e, persistindo a falha, responder ao app que a mensagem chegou à equipe e vai aparecer
  em instantes, guardando a confirmação para que o reenvio do mesmo rascunho na mesma instância grave
  sem chamar o CMV de novo.
- **FR-045**: O app MUST ter estados definidos para lista de conversas vazia, carregamento (lista e
  conversa), erro de carregamento com "Tentar de novo", envio em andamento ("Enviando…") e conversa de
  setor desligado ou apagado aberta pela notificação (histórico visível, campo de escrita trocado pelo
  aviso "Essa equipe não atende mais pelo app.").
- **FR-046**: O app (lista, conversa, ponto de entrada) e a tela Chat do app no hub MUST atender
  WCAG 2.1 nível AA (decisão 10 do PLANO): contraste, rótulo acessível em todo botão de ícone, mensagem
  nova anunciada a leitor de tela, cor do setor nunca como único identificador, foco visível, área
  tocável ≥ 44×44 px.
- **FR-047**: Monitoração (decisão 9 do PLANO): registros sem dado pessoal; alerta por e-mail ao
  endereço configurado no servidor quando (a) o número de contas com erro de canal aumentar,
  (b) houver mensagem de motorista sem nenhum aviso do CMV recebido há mais de 2 h, ou (c) o
  armazenamento de fotos passar de 80 % ou atingir o teto — no máximo um e-mail por motivo a cada 6 h.
- **FR-048**: As fotos do chat MUST respeitar um teto total de armazenamento (padrão 2 GB, decisão 6);
  no teto, foto do motorista é recusada com "Não foi possível enviar fotos agora. Envie só texto ou
  tente mais tarde." e foto da equipe vira o texto "A equipe enviou uma foto que não pôde ser guardada.".
- **FR-049**: Conta de motorista desativada MUST NOT receber notificação push do chat; respostas a
  atendimentos já abertos continuam gravadas no histórico.
- **FR-050**: A autenticação do webhook MUST usar a assinatura por mensagem que o CMV oferece
  (`X-Assinatura-Conexao`, HMAC-SHA256 do corpo bruto, comparação em tempo constante — decisão 7 do
  PLANO, ramo "HMAC"). A doc não traz carimbo de tempo: replay de aviso legítimo é neutralizado pela
  idempotência (FR-019) e declarado no PR. A chave hoje é o Token da Empresa; o contrato pede um
  segredo dedicado da conexão no mesmo cabeçalho (troca só de configuração, sem código).

### Restrições decididas pelo operador (PLANO.md — como, detalhado no plan)

- Criação de canal por **fila no banco alimentada por gatilho** (os 7 caminhos de cadastro — 2 no
  backend e 5 só em SQL — passam a criar canal sem alteração); processamento por **um único
  processador** com exclusão mútua.
- CPF lido apenas por função restrita ao papel de serviço do processamento; o papel das sessões
  continua sem acesso. A decisão 3 do PLANO revoga, **somente para este uso**, a regra "o CPF NUNCA sai
  por API" registrada na migration 0085 (linha 22).
- As chamadas antigas ao CMV no envio em massa ficam como estão nesta entrega.
- Recursos de produção (conexão e webhook no CMV, credencial e segredo na configuração do serviço,
  migration no banco do hub de produção, deploy, disparo da carga inicial) são **paradas do operador**
  pelo rito de produção — fora da execução autônoma.

### Key Entities

- **Configuração de setor do app**: identificador do setor no CMV + chave "aparece no app" + quem/quando
  alterou. Ausência de registro = setor novo, oculto.
- **Auditoria da configuração**: usuário, data/hora, setor, estado anterior, estado novo.
- **Canal do motorista no CMV**: vínculo 1:1 entre a conta de motorista e o contato no CMV; situação
  (na fila, criado, com erro), tentativas, último erro (sem dados pessoais), se o CPF estava pendente.
- **Pedido de sincronização de canal**: um pendente por conta; criado por cadastro, mudança de nome ou de
  CPF; consumido pelo processamento.
- **Conversa**: motorista + setor (por identificador); atendimento corrente no CMV; se está encerrada;
  data da última mensagem.
- **Mensagem**: conversa, autor (motorista ou equipe, com nome exibível do atendente), texto e/ou imagem,
  data/hora, identificador no CMV (chave de idempotência), situação de envio e de leitura.

## Success Criteria

### Measurable Outcomes

- **SC-001**: O motorista envia a primeira mensagem a um setor em até 3 toques a partir da tela inicial
  (Fale com a Movee → setor → enviar).
- **SC-002**: Com a conversa aberta, 95% das respostas da equipe aparecem no app em até 15 s; a
  notificação push chega em até 1 minuto.
- **SC-003**: Setor renomeado, criado ou com horário alterado no CMV reflete no app e no hub em até
  60 s; setor novo nunca aparece no app antes de ser ligado no hub (0 ocorrências).
- **SC-004**: 100% dos envios para setores não habilitados são recusados (verificado por teste que
  forja o setor).
- **SC-005**: Com a plataforma CMV disponível, 99% das contas novas têm o canal criado em até 5 minutos
  após o cadastro, por qualquer um dos 7 caminhos de cadastro, inclusive durante a carga inicial (contas
  novas têm prioridade sobre a carga). Lotes de cadastro com mais de 300 contas seguem o ritmo de
  1 conta/s (FR-032): ~1 h para 3.600 contas.
- **SC-006**: Zero contatos duplicados no CMV para uma mesma conta, mesmo com várias instâncias do
  backend e reentregas.
- **SC-007**: Mil motoristas abrindo a lista de setores no mesmo minuto geram no máximo uma consulta de
  setores ao CMV por instância nesse minuto.
- **SC-008**: Zero ocorrências de CPF em logs, respostas ao app, respostas ao hub, mensagens de erro e
  auditoria (verificado por varredura nos testes e nos logs dos testes de integração).
- **SC-009**: Respostas da equipe reentregues pelo CMV geram 0 mensagens duplicadas e 0 notificações
  duplicadas.
- **SC-010**: Com o CMV indisponível, o motorista continua vendo a última lista de setores válida, e
  nenhuma mensagem é exibida como enviada sem confirmação.

## Fora do escopo da v1

Áudio, vídeo, documentos (PDF); editar ou apagar mensagem; indicador "digitando"; pesquisa de
satisfação do CMV no app; apagar o contato no CMV ao desativar a conta; migrar as chamadas antigas do
envio em massa para o ponto de integração novo.

## Delta Requirements

**Skip**: feature puramente nova; o corpus canônico `docs/specs/current/` não existe neste repositório e
nenhuma capability documentada é alterada (a regra de CPF da migration 0085 é revogada só para este uso,
registrada em "Restrições decididas pelo operador") — agente-00c-feature-orchestrator, 2026-12-07
