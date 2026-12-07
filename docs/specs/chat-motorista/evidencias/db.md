# Evidencia — migration 0136 em banco (hub-test-*, 2026-12-07)

Driver: `infra/hub/testes/hub-chat-motorista-db.sh` (stack efemero, todas as migrations aplicadas).

- Execucao limpa: `CHAT-MOTORISTA-DB: PASS=70 FAIL=0`, exit 0.
- Idempotencia: 0136 reaplicada sem erro; `SchemaMigration` com 1 linha.
- Desvio registrado: o papel anonimo do hub e `hub_web_anon` (nao existe role `anon`); o REVOKE das 4 tabelas usa `PUBLIC, hub_web_anon, authenticated`.
- `hub_cmv_saude()` devolve camelCase (`pendentes, comErro, semTelefone, cpfPendente, sincronizados, pedidoMaisAntigoEm, webhookUltimoEm, pushSemVinculo, pushAmbiguo` + `alertaErroEm, alertaErroQtd, alertaWebhookEm`); `avaliarAlertas` (4.1.3) le essas chaves.

## Controles negativos (guarda anti-oco: o driver aborta se o corpo vivo nao mudou)

| Guarda | Reversao | Falhas com a guarda removida | Falhas restaurada |
|---|---|---|---|
| G-CPF-CLAIM | `IF false` no lugar da checagem de claim em `hub_cmv_contato_reivindicar` | 2 | 0 |
| G-WEBHOOK-CLAIM | idem em `hub_cmv_webhook_registrar` | 3 | 0 |
| G-IDEMP-WEBHOOK | `ON CONFLICT ... DO UPDATE` no lugar de `DO NOTHING` | 1 | 0 |
| G-GRUPO | `IF false` no filtro de grupo | 2 | 0 |

Os negativos entram DEPOIS do teste de reaplicacao (que restauraria o corpo original).
