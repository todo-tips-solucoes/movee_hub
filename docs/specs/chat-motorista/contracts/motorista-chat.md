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

`{ conversas: ConversaResumo[] }`, ordenado por `ultimaEm` desc.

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

`{ mensagens: Mensagem[], encerrada: boolean, encerradaPor: string|null, encerradaEm: ISO|null }`,
em ordem crescente de `id`.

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
| texto | string | se não houver imagem | `trim`, 1..2000 |
| imagem | file | se não houver texto | JPEG/PNG/WebP por magic bytes (`detectarImagem`), ≤ 5 MB; `Content-Type` declarado ignorado |

Ordem: rate limit → setor ∈ habilitados (cache) → validação → `garantirCanal` → preparar conversa →
abrir atendimento se preciso → `enviarTexto`/`enviarImagem` → gravar imagem no volume → registrar
mensagem. Nada é gravado como enviado antes da confirmação do CMV (FR-024).

### Response (201)

`{ mensagem: Mensagem, novoAtendimento: boolean }` — quando `novoAtendimento`, a mensagem de sistema
correspondente já está gravada e vem no próximo `?desde`.

### Error Responses

| Status | Code | Description |
|--------|------|-------------|
| 403 | SETOR_INDISPONIVEL | setor não habilitado/inexistente (FR-011; inclui setor desligado com conversa antiga) |
| 413 | IMAGEM_GRANDE | acima de 5 MB |
| 422 | TEXTO_INVALIDO | vazio ou > 2000 |
| 422 | IMAGEM_INVALIDA | tipo não permitido / disfarçado |
| 429 | LIMITE_MENSAGENS | acima de 20/min |
| 422 | CMV_RECUSOU | regra de negócio do CMV (`mensagem` saneada vai em `motivo`) |
| 503 | CMV_INDISPONIVEL | timeout/5xx/credencial/contrato a confirmar |

## GET /motorista/chat/midia/:mensagemId

`mensagemId` inteiro (senão 404). RPC confere a posse. 200 com bytes, `Content-Type` do banco,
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
