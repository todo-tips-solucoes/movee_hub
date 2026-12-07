# Contrato: porta interna do CMV (`lib/cmv-client.js`) e webhook

Contrato **interno** (operações e DTOs próprios) com o mapeamento de cada operação para o Chat Master
Veloz. Fontes (FR-036): artigos da documentação oficial — skill `cmv-api`, caminhos relativos a
`references/docs/` — e, para o que ainda não existe na plataforma, a proposta
`docs/plans/chat-motorista/CONTRATO-API-CMV-CLIENTE.md` (citada como "contrato §N"), marcada
**aguarda entrega do CMV**. Só `lib/cmv-transporte-real.js` (FASE 10) conhece endpoints; banco, fila,
hub, app, rotas internas e o normalizador de eventos não mudam quando o CMV entregar.

## Configuração (somente servidor — FR-035/FR-042-INFRA-REFRESH)

| Variável | Obrigatória | Uso |
|---|---|---|
| `CMV_CHAT_MODO` | não | `simulador` → `lib/cmv-simulador.js`; ausente/outro → transporte real |
| `CMV_CHAT_BASE_URL` | modo real | `https://api2.chatmasterveloz.com` (base de todos os artigos `api/*`) |
| `CMV_CHAT_TOKEN` | modo real | **Token da Conexão** "App Motorista" (Chat Externo), enviado como `Authorization: Bearer <token>` (padrão de todos os artigos `api/*`); nunca em log, erro, resposta ou commit |
| `CMV_CHAT_TIMEOUT_MS` | não | padrão 10000 |
| `CMV_WEBHOOK_CHAVE_HMAC` | sim (rota ativa) | chave do HMAC do webhook. Hoje: o **Token da Empresa** (`api/api-listar-entregas-do-webhook-da-conexao.md`); quando o CMV entregar o segredo dedicado (contrato §3), troca-se só o valor |
| `CMV_WEBHOOK_CHAVE_HMAC_ANTERIOR` | não | aceita durante a troca (FR-041-INFRA-KEY) |
| `CMV_CHAT_MIDIA_HOSTS` | não | hosts permitidos para `baixarMidia`, separados por vírgula; padrão = host de `CMV_CHAT_BASE_URL`. O host real de `mensagem.mediaUrl` não está documentado: medido na FASE 10 |
| `CMV_SIMULADOR_EVIDENCIA` / `CMV_SIMULADOR_CONTROLE` | não | arquivos do simulador (testes/E2E) |
| `CMV_WEBHOOK_MIDIA_TIMEOUT_MS` | não | padrão 4000 — tempo limite de `baixarMidia` no webhook |
| `CMV_CHAT_MIDIA_TETO_BYTES` | não | padrão 2147483648 (2 GB) — FR-048 |
| `CMV_ALERTA_EMAIL` | não | destinatário dos alertas do FR-047; ausente = só log |

Sem `CMV_WEBHOOK_CHAVE_HMAC` a rota do webhook responde 503 e loga uma vez no boot. Modo `simulador`
com `NODE_ENV=production` → integração desligada (todas as operações = indisponível) e log de alerta.

### Regras de segurança da porta (gate owasp)

- **HTTPS obrigatório** no modo real: `CMV_CHAT_BASE_URL` que não comece com `https://` → integração
  desligada no boot, com log (M2).
- **Log de erro**: nunca o objeto de erro do cliente HTTP, a requisição, o corpo enviado (o nome do
  contato carrega CPF) nem cabeçalhos; só `operacao`, `tipo`, `codigo`, `status` HTTP e `conta_id`
  quando houver (M3).
- **Corpo do webhook nunca é logado nem guardado inteiro**: ele carrega o Token da Conexão
  (`token_origin`, `connection_token`, `ticketData.whatsapp.token` — `api/webhooks-da-conexao.md`).
  O normalizador copia só os campos do DTO `EventoCmv`.
- **Mídia da equipe** (`baixarMidia`): só URL `https://` cujo host está em `CMV_CHAT_MIDIA_HOSTS`,
  `redirect: 'error'`, teto de 5 MB lido em streaming (aborta ao passar), tipo conferido por
  `detectarImagem` (M4 — SSRF).
- **Webhook**: HMAC-SHA256 do **corpo bruto** (antes de qualquer `JSON.parse`), cabeçalho
  `X-Assinatura-Conexao: sha256=<hex>`, comparado com `crypto.timingSafeEqual` contra a chave atual e
  a anterior (M6). O artigo não diz a codificação do HMAC; `hex` é a do exemplo do Webhook do MCP
  (`references/mcp-assistentes-de-ia.md` §8) e é conferida no primeiro aviso real (FASE 10). Sem carimbo
  de tempo na doc: replay é neutralizado pela idempotência (FR-019). Falha de autenticação é logada
  com IP e contagem, nunca com o valor recebido (L4).

## Erro único: `CmvErro`

| Campo | Tipo | Notas |
|---|---|---|
| `tipo` | `'negocio' \| 'indisponivel'` | FR-037: timeout, 5xx, 429, sem resposta, credencial recusada (401/403), contrato não entregue → `indisponivel`; demais 4xx com motivo (inclusive os `ERR_*` nomeados do contrato §1) → `negocio` |
| `codigo` | enum | `CMV_INDISPONIVEL`, `CMV_RECUSOU`, `CREDENCIAL_RECUSADA`, `CONTRATO_A_CONFIRMAR`, `DADOS_INVALIDOS` (mesmo enum de `ContaMotoristaCmv.erro_codigo`) |
| `mensagem` | string \| null | só `negocio`; saneada (padrão de CPF/CNPJ/e-mail removido) e truncada a 200 caracteres |
| `timeout` | boolean | `true` só em tempo esgotado (o envio decide `incerto`) |

Nunca carrega corpo de requisição, URL com credencial nem o token.

## Operações

| Operação | Entrada | Saída | Mapeamento no CMV | Usada por |
|---|---|---|---|---|
| `listarSetores()` | — | `Setor[]` | `GET /api/company/queues` (`api/api-listar-setores-da-empresa.md`); campos da resposta: **aguarda entrega do CMV** (contrato §4) | `lib/cmv-setores.js` |
| `salvarContato({chaveExterna, contatoRef, nome, cpf})` | `chaveExterna = 'conta-motorista-<id>'`; `nome` = `montarNomeContato()`; `cpf` = 11 dígitos ou null | `{contatoRef \| null}` | sem `contatoRef`: `POST /api/contacts` com `name`, `cpfcnpj` (só se `cpf`) e `extraInfo: [{name:'externalId', value: chaveExterna}]` (`api/api-criar-contato.md`); com `contatoRef`: `POST /api/contact/update` com `id`, `name`, `cpfcnpj` (`api/api-atualizar-contato.md` — sem `extraInfo`, que substituiria o conjunto). `id` na resposta de criar e upsert por `externalId`: **aguarda entrega do CMV** (contrato §5) | worker (FR-029/FR-051) |
| `entregarMensagem({chaveExterna, setorId, texto, chaveIdempotencia})` | texto 1..2000; chave uuid | `{atendimentoRef, cmvMensagemId, ticketCriado, enviadaEm}` | `POST /api/chat-externo/cliente/mensagem` (contrato §1) — **aguarda entrega do CMV** | rota de envio (FR-015) |
| `entregarImagem({chaveExterna, setorId, buffer, mime, texto?, chaveIdempotencia})` | mime ∈ jpeg/png/webp | idem | `POST /api/chat-externo/cliente/midia` (contrato §2) — **aguarda entrega do CMV** | rota de envio |
| `baixarMidia({midiaRef})` | `mensagem.mediaUrl` do aviso | `{buffer, mime}` (≤ 5 MB; `detectarImagem`) | GET na URL, host na allowlist | webhook |
| `autenticarWebhook(corpoBruto, cabecalhos)` | | `boolean` | `X-Assinatura-Conexao` (acima) — **mesma função nos dois modos** | webhook |
| `normalizarEvento(corpoBruto)` | | `EventoCmv \| null` | formato documentado do Webhook da Conexão (abaixo) — **mesma função nos dois modos** | webhook |

Só `listarSetores`, `salvarContato`, `entregar*` e `baixarMidia` passam pelo transporte do modo
ativo. `autenticarWebhook` e `normalizarEvento` são funções puras da porta: o simulador assina e
emite avisos no formato documentado, então teste e produção exercitam o mesmo código.

### DTO `Setor`

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | `queueId` como texto, `^[A-Za-z0-9_-]{1,64}$` (outro formato → setor descartado e logado) |
| `nome` | string | |
| `cor` | string | `#RRGGBB`; fora do formato → `#64748B` |
| `horario` | `{dia: 0..6, inicio: 'HH:MM', fim: 'HH:MM'}[]` | normalizado pelo transporte (research Decision 3) |
| `atendentes` | number \| null | null se o CMV não informar |

### DTO `EventoCmv` e mapeamento do Webhook da Conexão (`api/webhooks-da-conexao.md`)

| Campo | Origem no aviso |
|---|---|
| `tipo` | `acao ∈ {from_internal, fila-data}` e `fromMe === true` → `mensagem`; `acao = closed` → `encerramento`; qualquer outra `acao` (inclusive `start`, `open`, `action_from_user`, tags, `action` sem `acao`) ou `fromMe === false` (eco do próprio motorista) → `ignorado` |
| `eventoId` | `eventoId` (log e diagnóstico; a idempotência de mensagem é por `cmvMensagemId`, que sobrevive a avisos diferentes da mesma mensagem) |
| `sequencia` | `sequencia` (FR-052) |
| `atendimentoRef` | `chamadoId` (texto) |
| `setorId` | `queueId` (texto) ou `ticketData.queueId` |
| `chaveExterna` | `contato.externalId` — contrato §3, **aguarda entrega do CMV**; null hoje |
| `cmvMensagemId` | `mensagem.id` (texto); obrigatório em `mensagem`, senão o evento vira `ignorado` |
| `autorNome` | null — o aviso documentado não traz o nome do atendente (`mensagem.userId` é só o id); a UI usa o nome do setor |
| `texto` | `mensagem.body`, truncado a 4000 |
| `midiaRef` | `mensagem.mediaUrl` quando `mensagem.mediaType` não é nulo; não-imagem → texto "A equipe enviou um anexo que o app ainda não abre." |
| `ocorridoEm` | `enviadoEm` (ISO-8601) |

Pendências de medição no primeiro aviso real (FASE 10): qual das duas `acao` grava a mensagem no
Chat Externo (a doc cita `from_internal` para Oficial e `fila-data` para QR Code — aceitamos as duas);
no `fila-data` "o texto está em `msg.message`", então o normalizador lê `mensagem.body ?? msg.message`.

## Simulador (`lib/cmv-simulador.js`)

Implementa as operações de transporte em memória: setores configuráveis; contatos por `chaveExterna`
(upsert — o comportamento pedido no contrato §5); ticket por `(chaveExterna, setorId)` reaproveitado
enquanto aberto e novo (`ticketCriado: true`) depois de encerrado; deduplicação por
`chaveIdempotencia` (mesma chave → mesmo resultado, sem nova mensagem); falhas injetáveis. Para os
testes, gera avisos **no formato documentado** assinados com `X-Assinatura-Conexao` usando a chave de
teste. Cada chamada grava uma linha em `CMV_SIMULADOR_EVIDENCIA` (nome do contato com CPF mascarado).

---

## Rota: `POST /integracoes/cmv/webhook`

**Auth**: `cmv.autenticarWebhook` (HMAC do corpo bruto). Pública no sentido de não usar sessão de
usuário — exceção documentada ao Princípio II (plan.md §Complexity Tracking). Montada em `server.js`
**antes** do `express.json()` global, com `express.raw({ type: '*/*', limit: '256kb' })` só nela.
Rate limit 600/min por IP. Endereço cadastrado em **Conexões › editar › aba Integrações › Webhook**
(`api/webhooks-da-conexao.md`) — parada do operador.

| Situação | Status | Corpo |
|---|---|---|
| assinatura ausente/inválida | 401 | vazio |
| `CMV_WEBHOOK_CHAVE_HMAC` não configurada | 503 | vazio |
| corpo malformado | 400 | vazio |
| `mensagem` nova | 200 | `{"ok":true}` — grava, enfileira push e dispara `processarAviso` (fire-and-forget) |
| `mensagem` repetida (mesmo `cmvMensagemId`) | 200 | `{"ok":true}` — nada gravado, nenhum push (FR-019) |
| `encerramento` | 200 | `{"ok":true}` |
| atendimento desconhecido, `divergente`, `ignorado` | 200 | `{"ok":true}` — log `[cmv-webhook] evento descartado: <motivo>` sem PII |
| falha do banco | 503 | vazio — recuperável pela listagem de entregas (FR-052) |

## Recuperação de avisos (FR-052, FASE 10)

`GET /api/webhook-da-conexao/entregas?destino=<url cadastrada>&desde=<cursor>&limite=500`
(`api/api-listar-entregas-do-webhook-da-conexao.md`, Bearer do Token da Conexão): devolve
`ultimaSequencia`, `temMais` e `entregas[{sequencia, eventoId, evento, entregue, statusHttp, corpo}]`.
O worker reprocessa cada `corpo` pelo mesmo `normalizarEvento` + `hub_chat_evento_registrar`
(idempotentes) e avança o cursor; a chamada é autenticada pelo nosso token, então não reconfere HMAC.
