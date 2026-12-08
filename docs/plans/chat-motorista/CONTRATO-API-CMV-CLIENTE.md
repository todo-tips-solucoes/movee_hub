# Proposta: API do lado do cliente para o Chat Externo (Chat Master Veloz)

Status: **proposta para a equipe de desenvolvimento do Chat Master Veloz** (decisão do operador em
2026-12-07). Nada aqui existe na plataforma hoje. É o contrato que o app do motorista precisa para
manter a tela própria aprovada.

## Por que é preciso (fatos da documentação oficial, skill `cmv-api`, lida em 2026-12-07)

| Fato | Artigo |
|---|---|
| O Chat Externo é uma página da plataforma aberta por link; o atendimento entra em **Aguardando**, no Setor da conexão. | Chat Externo (`clihelper.chatmasterveloz.com/docs/chat-externo`) |
| A API do Chat Externo só envia **para** o cliente: `POST /api/chat-externo/mensagem` e `POST /api/chat-externo/midia`, com `ticketId`. | API Chat Externo Mensagem de Texto; Enviar Arquivo; Enviar Arquivo por URL |
| Criar ticket por API numa conexão de Chat Externo é recusado: `400 ERR_CHAT_EXTERNO_SO_PELA_PAGINA`. | API Criar Ticket |
| No Chat Externo, o telefone digitado não é verificado. | Chat Externo, "Como a conversa chega à equipe" |
| Contatos já aceitam `name`, `number` e `cpfcnpj` por `POST /api/contacts`. | API Criar Contato |
| Os setores saem de `GET /api/company/queues`; o formato da resposta não está documentado. | API Listar Setores da Empresa |
| O Webhook da Conexão traz `acao`, `chamadoId`, `fromMe`, `eventoId` (dedupe), `sequencia`, `origemDoEvento`, `ticketData` e `open`/`closed`, e o corpo carrega o Token da Conexão. | Webhooks da Conexão |
| O aviso **é assinado** quando há Token da Empresa: `X-Assinatura-Conexao: sha256=<HMAC-SHA256 do corpo>`, com o **Token da Empresa** como chave; aviso perdido é rebuscado por 7 dias em `GET /api/webhook-da-conexao/entregas`. (Correção de 2026-12-07: a primeira versão desta proposta dizia que não havia assinatura.) | API Listar Entregas do Webhook da Conexão |
| O Token da Empresa vale pela empresa inteira e gerar outro derruba o anterior na hora. | Token da Empresa em Configurações |
| A resposta de `POST /api/contacts` não está documentada, e contato só é buscado por telefone (`GET /api/contacts/single`). | API Criar Contato; API Obter um Contato |

Conclusão: hoje não existe chamada para um sistema próprio entregar a mensagem do cliente, nem
abrir o atendimento dele. Sem isso a tela aprovada não funciona.

## O que se pede (seguindo as convenções da própria API)

Base, autenticação e erros iguais aos das outras chamadas: `https://api2.chatmasterveloz.com/api/...`,
`Authorization: Bearer <Token da Conexão>` da conexão de Chat Externo "App Motorista".
Chamada **servidor a servidor**: o token nunca vai ao celular; quem chama é o backend da Movee, que
já autenticou o motorista.

### 1. Entregar mensagem do cliente

`POST /api/chat-externo/cliente/mensagem` (JSON)

```json
{
  "contato": {
    "externalId": "conta-motorista-1234",
    "name": "Nome Completo — CPF 123.456.789-00",
    "cpfcnpj": "12345678900",
    "number": "5511999998888"
  },
  "queueId": 9,
  "body": "Oi, minha semana passada não apareceu no repasse.",
  "chaveIdempotencia": "4f1c2b7e-...-uuid"
}
```

- **`contato.externalId`** (obrigatório): identificador estável do cliente no sistema chamador. É
  por ele que a plataforma acha o contato. O telefone deixa de ser a chave, porque não é
  verificado e pode faltar.
- **`contato.name`, `cpfcnpj`, `number`**: criam o contato na primeira vez e atualizam o cadastro
  quando mudam.
- **`queueId`** (obrigatório): o Setor. Precisa estar entre os Setores da conexão; senão `400`.
- **Ticket:** usa o atendimento aberto ou aguardando desse contato nesse Setor. Se não houver,
  cria um em **Aguardando**, respeitando **Novo ticket ao reabrir**. O atendimento nasce com os
  mesmos sinais do Chat Externo, e o selo passa a dizer que a identidade foi informada pelo sistema
  integrado.
- **`chaveIdempotencia`** (obrigatório): com a mesma chave em até 24 h, a plataforma devolve o
  resultado da primeira chamada sem criar uma segunda mensagem. Evita duplicidade quando a rede cai
  e o app reenvia.
- **Resposta `200`/`201`:** `{ "ticketId", "protocolo", "mensagemId", "contactId", "ticketCriado": true|false }`.
- **Erros nomeados**, no padrão `ERR_*`: setor fora da conexão, contato bloqueado (Blacklist),
  conversa bloqueada, corpo vazio ou grande demais, limite de taxa (`429`).

### 2. Entregar foto do cliente

`POST /api/chat-externo/cliente/midia` (multipart, campo `medias`, igual ao `api/chat-externo/midia`)
com os mesmos campos `contato[externalId]`, `queueId`, `chaveIdempotencia` e `body` opcional como
legenda. Aceita JPEG, PNG e WebP de até 5 MB.

### 3. Segredo dedicado para a assinatura do Webhook da Conexão

A assinatura já existe (`X-Assinatura-Conexao`, chave = Token da Empresa). Pede-se só trocar a
**chave**: um **segredo de webhook da conexão**, gerado na aba **Integrações**, no **mesmo cabeçalho e
algoritmo** — assim o backend da Movee não precisa guardar o Token da Empresa, que fala pela empresa
inteira. Na troca, assinar por um período com o segredo novo e aceitar que o integrador ainda confira
pelo anterior (ou documentar que a troca é imediata, como a do Token da Empresa).

O aviso também passa a trazer `contato.externalId`, para a resposta da equipe ser roteada ao
motorista certo sem consultar telefone.

### 4. Documentar a resposta da lista de setores

Para `GET /api/company/queues`, documentar os campos `id`, `name`, `color` e o horário por dia.
O hub mostra esses dados e o app calcula "Atende agora" e "Abre seg., 8h" a partir deles.

### 5. Contato por `externalId` em `POST /api/contacts`

Aceitar `externalId` (campo próprio, ou casar pelo `extraInfo` de nome `externalId`) e **documentar a
resposta** com o `id` do contato. Com o mesmo `externalId`, a chamada atualiza em vez de criar (upsert).
Assim o contato criado no cadastro do motorista é o mesmo que a entrega de mensagem (§1) encontra, e
uma nova tentativa depois de queda de rede não duplica o contato.

## O que NÃO se pede (já existe e será usado)

- `POST /api/contacts`, para criar o contato no cadastro do motorista, com `name` e `cpfcnpj`.
- `POST /api/chat-externo/mensagem` e `POST /api/chat-externo/midia`: não são usados pelo app,
  porque quem responde é a equipe, pela tela.
- `open` e `closed` no Webhook da Conexão, para o app mostrar "Atendimento encerrado".
- `eventoId` e `sequencia`, para descartar aviso repetido e perceber aviso perdido.
- `GET /api/webhook-da-conexao/entregas`, para rebuscar aviso perdido.
- `X-Assinatura-Conexao`, para autenticar o aviso (com o Token da Empresa até o §3 existir).

## Do lado da Movee (já planejado na pipeline `chat-motorista`)

O adaptador real (`lib/cmv-client.js`, FASE 10 do `docs/specs/chat-motorista/tasks.md`) será escrito
contra **este** contrato, ajustado ao que a plataforma de fato entregar. Até lá, todo o resto roda
contra o simulador.
