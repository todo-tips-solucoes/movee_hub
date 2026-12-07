# Contrato: rotas do hub — tela "Chat do app" (`routes/hub-chat-app.js`)

**[PROPOSTA — a validar na implementação]** — API nova.

Montada em `app.use('/api/v1/hub/chat-app', hubChatAppRoutes.router)` (padrão `server.js:2848`).
Cadeia por rota (helper novo `lib/hub-rota.js`, cópia fiel de `routes/hub-campanhas.js:53-101`):
`requireModuloAtivo('chat_app')` → `requirePermission('chat_app.configurar')` → rate limit de
escrita (60/15 min por usuário) → reconferência da permissão na **entidade ativa do token** →
entidade ∈ grupo Movee (`mesmoGrupoQue(entidadeAtiva, 6, {})`, senão 403 `FORA_DO_GRUPO_MOVEE`).
As RPCs reconferem a permissão no banco (`hub_adiantamento_tem_permissao('chat_app.configurar')`).
Leitura e escrita exigem a mesma permissão (FR-004). Página: `frontend_v2/app/hub/dashboard/chat_app/page.tsx`
(rota por convenção `moduloParaRota`), cliente `frontend_v2/lib/hub/chat-app-api.ts` (padrão
`campanhas-api.ts`: `criarRequest(falha)` + mapa de mensagens).

Erros: `{ "erro": "<CODIGO>" }` — 401 `NAO_AUTENTICADO`, 403 `PERMISSAO_NEGADA` /
`MODULO_DESABILITADO` / `FORA_DO_GRUPO_MOVEE`, 400 `ENTIDADE_NAO_SELECIONADA`, 429 `LIMITE_EXCEDIDO`.

## GET /api/v1/hub/chat-app/setores

### Response (200)

| Field | Type | Description |
|-------|------|-------------|
| setores | `SetorHub[]` | todos os setores do CMV, na ordem do CMV |
| atualizadoEm | ISO-8601 | idade da lista ("Atualizado há 12 s") |
| cmvDisponivel | boolean | false = lista servida do último snapshot válido |

`SetorHub`: `{ id, nome, cor, horarioTexto, aberto, situacao, atendentes: number|null, habilitado: boolean, novo: boolean }`
— `novo` = sem linha em `ChatSetorApp` (FR-003; `habilitado` false). `horarioTexto` montado no
servidor a partir das faixas ("Seg. a sex. 8h–18h, sáb. 8h–12h", "Todos os dias, 24h").

| Status | Code | Description |
|--------|------|-------------|
| 503 | SETORES_INDISPONIVEIS | CMV falhou e nunca houve lista |

## POST /api/v1/hub/chat-app/setores/atualizar

Força nova consulta ao CMV (single-flight; ignora o TTL). Rate limit de escrita. Response 200 igual
ao GET.

## PUT /api/v1/hub/chat-app/setores

### Request

| Field | Type | Required | Validation |
|-------|------|----------|------------|
| alteracoes | `{ setorId: string, habilitado: boolean }[]` | yes | 1..200 itens; `setorId` ∈ lista atual do CMV (senão 422 `SETOR_DESCONHECIDO`); sem repetição |

### Response (200)

`{ alteradas: number, habilitados: number }` — após salvar, a instância invalida o seu snapshot.
Auditoria: `registrarAuditoria({ acao: 'chat_app.setores_salvos', recurso: 'ChatSetorApp',
detalhes: { alteracoes: [{ setorId, antes, depois }] } })` — só os itens que de fato mudaram (FR-005).

| Status | Code | Description |
|--------|------|-------------|
| 422 | VALIDACAO | corpo fora do formato |
| 422 | SETOR_DESCONHECIDO | `setorId` fora da lista atual |

## GET /api/v1/hub/chat-app/canais

### Response (200)

`{ comCanal: number, naFila: number, comErro: number, cpfPendente: number,
pedidoMaisAntigoEm: ISO|null, webhookUltimoEm: ISO|null, midiaUsoBytes: number, midiaTetoBytes: number }`
(FR-033, FR-047, FR-048). Fonte: RPC `hub_cmv_monitoracao()`. Nunca CPF, nome ou CNPJ de motorista.
