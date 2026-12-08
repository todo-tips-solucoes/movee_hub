# 9.2 Controle negativo com guarda anti-oco (2026-12-07)

Regra: neutralizar a linha marcada, conferir NO ARQUIVO (ou no corpo vivo da funcao) que o padrao sumiu, medir,
restaurar e conferir que nao sobrou diferenca. Backend: guarda aborta se o padrao continua no arquivo; banco: o driver
`hub-chat-motorista-db.sh` (CHAT_NEG=...) aborta se o padrao continua no corpo vivo (`pg_get_functiondef`).

| ID | Como foi neutralizada | Teste que cobre | Falhas SEM a guarda | Falhas restaurada |
|---|---|---|---|---|
| G-WEBHOOK-AUTH | `if (!assinaturaConfere(...))` -> `if (false)` em `routes/cmv-webhook.js` | `hub-cmv-webhook-unit` | 2 | 0 |
| G-WEBHOOK-AUTH | idem, no driver `hub-chat-motorista-integration.sh` (8.1) | 8.1 (webhook pelo proxy) | 2 (byte alterado e sem cabecalho respondem 200, nao 401) | 0 (8 PASS) |
| G-SETOR | `every(existentes.has)` -> `false` em `routes/hub-chat-app.js` | `hub-chat-app-rotas-unit` | 1 | 0 |
| G-HTTPS | `httpsOk = true` em `lib/cmv-client.js` | `hub-cmv-client-unit` | 1 | 0 |
| G-WEBHOOK-CLAIM | `hub_cmv_webhook_registrar` sem a checagem da claim | `hub-chat-motorista-db.sh` (CHAT_NEG=claim_webhook) | 3 | 0 (77 PASS) |
| G-IDEMP-WEBHOOK | dedupe do eventoId removido | idem (CHAT_NEG=idemp) | 1 | 0 |
| G-CPF-CLAIM | `hub_cmv_contato_reivindicar` sem a claim | idem (CHAT_NEG=claim_cpf) | 2 | 0 |
| G-GRUPO | reivindicar sem o filtro de grupo Movee | idem (CHAT_NEG=grupo) | 2 | 0 |
| link `/chat` (D1) | allowlist do CHECK sem `/chat` (so no stack efemero) | `hub-chat-motorista-db.sh` | 1 (`/chat` recusado) | 0 (allowlist restaurada igual) |

Restauracao conferida: `git status` do backend sem diferenca; `grep "if (false)"` em `cmv-webhook.js` = 0; nenhum container/volume hub-test-* sobrando.
