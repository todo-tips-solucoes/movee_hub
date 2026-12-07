# Contrato — chamadas do backend à API do CMV (`lib/cmv-client.js`)

Único ponto do backend que fala com a API do CMV nesta feature (as chamadas antigas do `server.js`
ficam como estão — decisão 8). Fatos = research.md §1 (F#). Nenhum campo, endpoint ou cabeçalho fora
desta tabela.

## Configuração (env do serviço backend)

| Variável | Uso | Segredo? |
|---|---|---|
| `CMV_API_BASE_URL` | base da API (a doc usa `https://api2.chatmasterveloz.com`; produção usa outro host — o operador informa). Sem `https://` → integração desligada (`// guarda:G-HTTPS`). | não |
| `CMV_CHAT_TOKEN` | token da conexão App Motorista (F15) — Bearer de todas as chamadas (R12). | **sim** |
| `CMV_EMPRESA_TOKEN` | Token da Empresa — **só** chave do HMAC do webhook (F13, R6). | **sim** |
| `CMV_TIMEOUT_MS` | padrão 10000. | não |
| `CMV_ALERTA_EMAIL` | destinatário do alerta (`lib/resend-email.js`). | não |
| `CMV_ALERTA_WEBHOOK_HORAS` | silêncio do webhook que dispara alerta; padrão 24. | não |

Ausente `CMV_API_BASE_URL` ou `CMV_CHAT_TOKEN` → `ativo() === false`: o worker não reivindica (a fila
espera, sem queimar tentativas) e a tela do hub responde `503 CMV_DESLIGADO`.

## Operações

| Função | Requisição (F#) | Resposta usada |
|---|---|---|
| `listarSetores()` | `GET /api/company/queues` (F6) | `extrairLista(corpo)` → `[{ id:int>0, nome:string }]`; item sem `id` inteiro positivo ou sem nome é descartado (log só da contagem). Aceita corpo array, ou objeto com a 1ª propriedade array entre `queues`, `data`, `rows`. |
| `atualizarConexao({ setorIds, saudacao })` | `POST /api/whatsapp/update` corpo **exatamente** `{ "queueIds": [...], "greetingMessage": "..." }`, sem `whatsappId` (edita a própria conexão do token — F7) | só o status (2xx = aceito). Corpo da resposta não é lido nem logado. |
| `buscarContato(numero)` | `GET /api/contacts/single` com corpo JSON `{ "number": "<dígitos>" }` (F11) por `https.request` (R4) | `extrairId(corpo)`; 404 → `null`. |
| `criarContato({ nome, numero, cpf })` | `POST /api/contacts` `{ "name", "number", "cpfcnpj" }` (F9; `cpfcnpj` omitido se `cpf` nulo) | `extrairId(corpo)` (pode ser `null` → R5). |
| `atualizarContato({ id, nome, numero, cpf })` | `POST /api/contact/update` `{ "id", "name", "number", "cpfcnpj" }` (F10; `cpfcnpj` omitido se nulo) | status. |

`extrairId(corpo)`: primeiro inteiro positivo ou string `^[0-9A-Za-z_-]{1,64}$` em `corpo.id`,
`corpo.contact.id`, `corpo.data.id`; senão `null`. Funções puras, exportadas e testadas com fixtures
sintéticas (L5).

## Erros

`CmvErro { tipo: 'negocio'|'indisponivel', codigo, status }`, sem mensagem do CMV (pode conter dado
pessoal): 401/403 → `indisponivel/CREDENCIAL_RECUSADA`; 429, 5xx, timeout (`AbortSignal.timeout`),
sem resposta → `indisponivel/CMV_INDISPONIVEL`; outro 4xx → `negocio/CMV_RECUSOU`. Exceção do
transporte nunca propaga; log só `[cmv] operacao=<op> codigo=<c> status=<n>` — nunca URL com
corpo, token, cabeçalho, nome, telefone ou CPF.

## Nome do contato (decisão 3)

`montarNomeContato(nome, cpf)` pura: `"<nome trim, espaços colapsados> — CPF 123.456.789-00"`; CPF
nulo/inválido → `"<nome> — CPF pendente"` e `cpfPendente: true`. `cpfcnpj` vai com os 11 dígitos
formatados `000.000.000-00` (formato do exemplo de F9).
