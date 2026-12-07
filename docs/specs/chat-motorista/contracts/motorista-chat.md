# Contrato: rotas do app motorista (`routes/motorista-chat.js`)

**[PROPOSTA — a validar na implementação]** — API nova, desenhada nesta feature.

Montadas em `server.js` como os demais sub-routers do app:
`motoristaRoutes.router.use('/', motoristaRoutes.authenticateMotorista, motoristaChatRoutes.router)`
(padrão `server.js:2774-2780`). O app chama via proxy `/api/motorista/chat/...`.

**Auth**: cookie `accessToken` do app (`authenticateMotorista`). Identidade **só** de
`req.motorista.cnpjPrestador` → claim `motoristaCnpj` (FR-010). Nenhum id de motorista, conta,
contato ou atendimento é aceito do cliente; `setorId` e `mensagemId` são conferidos contra a conta
pela RPC.

Erros no formato existente do app: `{ "erro": "<CODIGO>" }`; o app mapeia código → texto em
português (tabela no fim). Infra do hub fora → 502 `INDISPONIVEL`.

## GET /motorista/chat/setores

Rate limit leitura (120/min por CNPJ). Só setores habilitados (FR-011/FR-009).

### Response (200)

| Field | Type | Description |
|-------|------|-------------|
| setores | `SetorApp[]` | vazio = app esconde "Fale com a Movee" |
| atualizadoEm | ISO-8601 | quando a lista foi obtida do CMV |

`SetorApp`: `{ id: string, nome: string, cor: string, aberto: boolean, situacao: string }` —
`situacao` = rótulo do FR-007 ("Atende 24h", "Atende até 18h", "Abre seg. às 8h").

| Status | Code | Description |
|--------|------|-------------|
| 503 | SETORES_INDISPONIVEIS | CMV falhou e nunca houve lista válida |

## GET /motorista/chat/conversas

### Response (200)

`{ conversas: ConversaResumo[], setoresHabilitados: number }`, ordenado por `ultimaEm` desc.
`setoresHabilitados` = quantos setores o app pode mostrar agora (o card da home usa este número para
aparecer/sumir — FR-009 — e soma `naoLidas` para o contador, numa chamada só).

| Field | Type | Description |
|-------|------|-------------|
| setorId | string | |
| setorNome | string | nome atual; setor sumido do CMV → "Equipe indisponível" |
| setorCor | string | |
| podeEnviar | boolean | setor ainda habilitado e existente |
| previa | string | "Você: …" / texto da equipe / "Foto", ≤ 80 caracteres |
| ultimaEm | ISO-8601 | |
| naoLidas | number | |
| encerrada | boolean | |

## GET /motorista/chat/conversas/:setorId/mensagens?desde=&antes=&limite=

`setorId` validado por regex `^[A-Za-z0-9_-]{1,64}$` (senão 404). `desde`/`antes` inteiros ≥ 0
opcionais e mutuamente exclusivos; `limite` 1..100 (padrão 50). Sem cursor = últimas `limite`.
Polling do app usa `desde=<último id>` (FR-021). Conversa inexistente → `{ mensagens: [] }`.

### Response (200)

`{ mensagens: Mensagem[], encerrada: boolean, encerradaPor: string|null, encerradaEm: ISO|null,
setorNome: string, setorCor: string, podeEnviar: boolean }`, em ordem crescente de `id`. `setorNome`/
`setorCor`/`podeEnviar` seguem as mesmas regras de `ConversaResumo` (a conversa abre direto pelo link
do push sem passar pela lista — FR-045).

| Field | Type | Description |
|-------|------|-------------|
| id | number | cursor |
| autor | `'motorista' \| 'equipe' \| 'sistema'` | |
| autorNome | string \| null | "Ana" (equipe) |
| texto | string \| null | sistema: montado na leitura ("Novo atendimento aberto com Financeiro", "Ana encerrou em 02/12 às 14:25. Precisa de mais alguma coisa? É só escrever.") |
| temImagem | boolean | |
| imagemUrl | string \| null | `/api/motorista/chat/midia/<id>` (sem extensão de arquivo) |
| criadaEm | ISO-8601 | |
| lida | boolean | só equipe/sistema |

## POST /motorista/chat/conversas/:setorId/lidas

Body JSON `{ ate: number }` → 204. Marca como lidas as mensagens da equipe/sistema com `id ≤ ate`.

## POST /motorista/chat/conversas/:setorId/mensagens

`multipart/form-data` (`multer` memoryStorage, 1 arquivo, 5 MB, 3 campos). Rate limit envio
20/min por CNPJ (FR-014).

| Field | Type | Required | Validation |
|-------|------|----------|------------|
| chave | string | yes | UUID v4 (`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`), gerada pelo app por rascunho (FR-043) |
| texto | string | se não houver imagem | `trim`, 1..2000 |
| imagem | file | se não houver texto | JPEG/PNG/WebP por magic bytes (`detectarImagem`), ≤ 5 MB; `Content-Type` declarado ignorado |

Ordem: rate limit → multer → validação (`setorId`, `chave`, texto/imagem) → confirmação pendente em
memória para a `chave`? (sim → pula para registrar — FR-044) → setor ∈ habilitados (cache) →
`hub_chat_envio_iniciar` (confere `habilitado` no banco; `ja_enviada` → 201 com a mensagem gravada;
`em_andamento` → 409) → se imagem: teto de armazenamento e gravação do arquivo → `garantirCanal`
(contato criado com nome e CPF antes da primeira entrega) → `entregarMensagem`/`entregarImagem` com
`chaveExterna`, `setorId` e `chaveIdempotencia` (o CMV escolhe ou abre o ticket — contrato §1) →
`hub_chat_mensagem_registrar_envio` com `atendimentoRef`/`ticketCriado` devolvidos (+2 tentativas);
`novoAtendimento` da resposta vem da RPC. Orçamento total de 25 s. Falha do CMV: `negocio` ou indisponível sem
timeout → `hub_chat_envio_encerrar(descartar)`; timeout → `incerto`; arquivo apagado nos dois casos.
Nada é gravado como enviado antes da confirmação do CMV (FR-024).

### Response (201)

`{ mensagem: Mensagem, novoAtendimento: boolean }` — quando `novoAtendimento`, a mensagem de sistema
correspondente já está gravada e vem no próximo `?desde`.

### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 403 | SETOR_INDISPONIVEL | setor não habilitado/inexistente (FR-011; inclui setor desligado com conversa antiga) |
| 409 | ENVIO_EM_ANDAMENTO | mesma `chave` com envio iniciado há < 30 s (FR-043) |
| 413 | IMAGEM_GRANDE | acima de 5 MB |
| 422 | CHAVE_INVALIDA | `chave` ausente/fora do formato ou de outra conversa (sem distinguir — anti-oráculo) |
| 422 | TEXTO_INVALIDO | vazio ou > 2000 |
| 422 | IMAGEM_INVALIDA | tipo não permitido / disfarçado |
| 429 | LIMITE_MENSAGENS | acima de 20/min |
| 422 | CMV_RECUSOU | regra de negócio do CMV (`mensagem` saneada vai em `motivo`) |
| 503 | CMV_INDISPONIVEL | timeout/5xx/429/credencial/API do contrato ainda não entregue/orçamento de 25 s estourado |
| 503 | GRAVACAO_PENDENTE | CMV confirmou, gravação local falhou 3× (FR-044) |
| 503 | ARMAZENAMENTO_CHEIO | teto de fotos do chat atingido (FR-048) |

## GET /motorista/chat/midia/:mensagemId

`mensagemId` inteiro (senão 404). Rate limit próprio de 240/min por CNPJ. RPC confere a posse. 200 com bytes, `Content-Type` do banco,
`X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=300` (reuso de `enviarFoto`,
agora em `lib/imagem.js`). Arquivo ausente → 404 `MIDIA_NAO_ENCONTRADA`.

## Textos do app por código

| Code | Texto |
|---|---|
| SETOR_INDISPONIVEL | Essa equipe não atende mais pelo app. |
| SETORES_INDISPONIVEIS | Não foi possível carregar as equipes agora. Tente de novo em instantes. |
| LIMITE_MENSAGENS | Você enviou muitas mensagens seguidas. Aguarde um instante. |
| IMAGEM_GRANDE / IMAGEM_INVALIDA | Envie uma foto JPG, PNG ou WebP de até 5 MB. |
| CMV_INDISPONIVEL / INDISPONIVEL / rede | Não foi possível enviar agora. Tente de novo. |
| CMV_RECUSOU | `motivo` recebido, ou o texto acima se vazio |
| ENVIO_EM_ANDAMENTO | Sua mensagem ainda está sendo enviada. Aguarde um instante. |
| GRAVACAO_PENDENTE | Sua mensagem chegou à equipe e vai aparecer aqui em instantes. |
| ARMAZENAMENTO_CHEIO | Não foi possível enviar fotos agora. Envie só texto ou tente mais tarde. |
| CHAVE_INVALIDA | Não foi possível enviar agora. Tente de novo. |

Dono único do mapa: `mensagemErroChat(erro)` em `frontend_motorista/lib/chat-api.ts` (FR-045; padrão
`lib/erros-adiantamento.ts`). `GRAVACAO_PENDENTE` limpa o campo de escrita (a mensagem foi entregue);
os demais preservam texto e foto (FR-024).
