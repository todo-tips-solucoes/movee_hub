# Contrato — tela "Chat do app" no hub (`routes/hub-chat-app.js`)

Montada com `criarRota({ modulo: 'chat_app', limiteEscrita, exigirGrupoMovee: true })` de
`lib/hub-rota.js` (FASE 1); permissão `chat_app.configurar` nas duas rotas. Proxy do `frontend_v2`
(`app/api/[...path]`) repassa os cookies; o browser nunca chama o backend direto.

## `GET /api/v1/hub/chat-app`

`200`:
```json
{
  "cmvDisponivel": true,
  "setores": [{ "id": 3, "nome": "Cadastro", "noApp": true }],
  "saudacao": "…",
  "gravadoEm": "2026-12-07T18:00:00Z",
  "saude": { "pendentes": 0, "comErro": 0, "semTelefone": 12, "cpfPendente": 40,
             "sincronizados": 900, "pedidoMaisAntigoEm": null, "webhookUltimoEm": null,
             "pushSemVinculo": 0, "pushAmbiguo": 0 }
}
```
`setores` = `listarSetores()` com `noApp = id ∈ ChatAppConfig.setor_ids`; id gravado que sumiu do CMV
aparece como `{ id, nome: null, noApp: true }` (o responsável vê e desmarca). CMV fora →
`cmvDisponivel:false`, `setores` só com os ids gravados (nome `null`), `saude` normal. Integração
desligada (`ativo()===false`) → `503 { erro: 'CMV_DESLIGADO' }`.

## `PUT /api/v1/hub/chat-app`

Corpo `{ "setorIds": [3, 16], "saudacao": "…" }`. Validação no servidor (`400 VALIDACAO`):
`setorIds` array de inteiros > 0, sem repetição, 0..50; `saudacao` string 1..1000 após `trim`
(sempre obrigatória — R11). Cada id precisa estar em `listarSetores()` de agora
(`// guarda:G-SETOR`; senão `400 SETOR_DESCONHECIDO`); CMV fora → `503 CMV_INDISPONIVEL`.

Ordem: `atualizarConexao` → só com 2xx grava `hub_chat_app_config_salvar` → `registrarAuditoria`
(`lib/hub-auditoria.js`, ação `chat_app.setores`, `antes`/`depois` = ids e saudação). CMV recusou →
`502 { erro: 'CMV_RECUSOU' }` e nada gravado. Responde o mesmo corpo do `GET`.

Textos da tela: research.md não inventa; os literais estão em spec.md §Textos.
