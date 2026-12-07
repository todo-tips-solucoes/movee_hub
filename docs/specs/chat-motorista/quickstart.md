# Quickstart: chat-motorista

Cenários que validam a implementação ponta a ponta. Ambiente: `hub-test-*` (drivers de
`infra/hub/testes/*.sh`, banco do hub com a 0136 aplicada) com o backend em
`CMV_CHAT_MODO=simulador`, `CMV_SIMULADOR_EVIDENCIA=/data/cmv.jsonl` e `CMV_WEBHOOK_CHAVE_HMAC` de teste.
Nenhum cenário toca produção nem o CMV real. Os eventos da equipe são injetados chamando a **rota
real** do webhook com avisos no **formato documentado do Webhook da Conexão** (`acao`, `chamadoId`,
`queueId`, `fromMe`, `eventoId`, `mensagem{id,body,mediaType,mediaUrl}`), assinados com
`X-Assinatura-Conexao: sha256=<HMAC hex do corpo>` pela chave de teste.

## Scenario 1: Motorista envia texto e recebe resposta (US1 — happy path)

1. No hub (usuário com `chat_app.configurar`, módulo `chat_app` ativo na entidade 6), ligar o setor
   "Financeiro" do simulador e salvar.
2. Logar no app com um motorista do grupo Movee; abrir "Fale com a Movee" → aparece só "Financeiro",
   com cor e situação de horário.
3. Escolher "Financeiro", escrever "Minha semana não apareceu" e enviar.
4. **Expected**: resposta 201; mensagem aparece como enviada; a evidência do simulador registra
   `salvarContato` com a chave externa `conta-motorista-<id>` (se o canal ainda não existia) e
   `entregarMensagem` com o `setorId` do Financeiro e a `chaveIdempotencia` do rascunho.
5. Injetar no webhook um aviso `from_internal` com `fromMe: true`, `mensagem.id = m-1` e o `chamadoId`
   devolvido pela entrega. Um aviso igual com `fromMe: false` (eco do motorista) não grava nada.
6. **Expected**: com a conversa aberta, a resposta aparece em ≤ 15 s (polling `?desde`); um `Aviso`
   categoria `chat` com `link_push=/chat/<setorId>` e as `AvisoEntrega` da inscrição de push foram
   criados; a lista de conversas mostra 1 não lida até a conversa ser aberta.

## Scenario 2: Webhook repetido não duplica (FR-019, SC-009)

1. Repetir o passo 5 do cenário 1 com o mesmo `mensagem.id = m-1` (e outro `eventoId`).
2. **Expected**: 200; `count(*)` de `ChatMensagem` com `cmv_mensagem_id='m-1'` = 1; nenhum `Aviso`
   novo.

## Scenario 3: Setor forjado e setor desligado (FR-011, SC-004)

1. Enviar `POST /motorista/chat/conversas/<setorId não habilitado>/mensagens`.
2. **Expected**: 403 `SETOR_INDISPONIVEL`; a evidência do simulador não registra nenhuma chamada.
3. Desligar "Financeiro" no hub e salvar; tentar enviar de novo na conversa do cenário 1.
4. **Expected**: 403 `SETOR_INDISPONIVEL`; o histórico continua listado; uma resposta injetada no
   atendimento antigo ainda é gravada.

## Scenario 4: CMV fora do ar (FR-024, FR-037, SC-010)

1. Injetar falha `indisponivel` no simulador para `entregarMensagem`; enviar uma mensagem.
2. **Expected**: 503 `CMV_INDISPONIVEL`; nenhuma linha nova em `ChatMensagem`; o app mostra "Não foi
   possível enviar agora. Tente de novo." e o texto continua no campo.
3. Injetar falha em `listarSetores` com o cache já populado e vencido.
4. **Expected**: `GET /setores` devolve a última lista válida; o hub mostra `cmvDisponivel=false`.

## Scenario 5: Canal criado por gatilho, em qualquer caminho de cadastro (US3, SC-005/SC-006)

1. Criar `ContaMotorista` por um caminho JS (`POST /api/v1/hub/motoristas/:id/credencial`) e por um
   caminho só-SQL (um `INSERT` direto, simulando as funções 0093/0095/0102/0121/0122).
2. **Expected**: uma linha `pendente` em `ContaMotoristaCmv` por conta, sem alterar os caminhos.
3. Subir duas instâncias do backend contra o mesmo banco e aguardar dois ciclos (≤ 60 s).
4. **Expected**: exatamente um `salvarContato` de criação por conta na evidência; situação `sincronizado`;
   nome `Nome Completo — CPF pendente` para conta sem CPF.
5. Gravar o CPF (`hub_entregador_documento_gravar`) do `Entregador` vinculado.
6. **Expected**: a conta volta a `pendente`; no ciclo seguinte, `salvarContato` com `contatoRef`,
   nome `— CPF 123.456.789-00` e `cpf=12345678900`; `cpf_pendente=false`.

## Scenario 6: Falha persistente e erro visível (FR-031)

1. Injetar falha permanente em `salvarContato`; criar uma conta.
2. **Expected**: tentativas com espera crescente; na 8ª, situação `erro` com `erro_codigo`; o painel
   "Canal de cada motorista" do hub conta 1 em "Com erro"; as outras contas seguem sendo processadas.

## Scenario 7: Permissão da tela do hub (FR-004)

1. Com usuário sem `chat_app.configurar`, chamar `GET` e `PUT /api/v1/hub/chat-app/setores`.
2. **Expected**: 403 nos dois; a entrada "Chat do app" não aparece no menu (`GET /me`).

## Scenario 8: Varredura de CPF (FR-030, SC-008)

1. Rodar os cenários 1–6 coletando logs do backend, respostas do app/hub e `Auditoria`.
2. **Expected**: nenhum casamento de `\d{3}\.?\d{3}\.?\d{3}-?\d{2}` com os CPFs semeados em logs,
   respostas, auditoria ou mensagens de erro (só a evidência do simulador recebe o nome, e com CPF
   mascarado).

## Scenario 9: Roundtrip End-to-End (obrigatório — borda backend↔frontend)

1. Com o ambiente de teste no ar, chamar de verdade (sem mock) `GET /api/motorista/chat/setores`,
   `GET /api/motorista/chat/conversas`, `GET …/mensagens` e `GET /api/v1/hub/chat-app/setores` pelo
   proxy de cada frontend.
2. Comparar o payload real com `contracts/motorista-chat.md` e `contracts/hub-chat-app.md`: nomes em
   camelCase, tipos (`naoLidas` number, `aberto` boolean, `atendentes` number|null), sem campo extra
   com CPF/CNPJ/`contatoRef`/`atendimentoRef`.
3. Os tipos TS do app (`frontend_motorista/lib/chat-api.ts`) e do hub
   (`frontend_v2/lib/hub/chat-app-api.ts`) parseiam o mesmo payload sem erro (teste unitário com o
   payload capturado como fixture).
4. **Expected**: zero divergência entre payload real, contrato e tipos dos frontends.

## Scenario 10: Push com deep link

1. No app com push ativo, receber a notificação do cenário 1 e tocar nela.
2. **Expected**: o app abre `/chat/<setorId>` (validado por `linkPermitido`); push antigo sem `url`
   continua abrindo `/avisos/<id>`.
