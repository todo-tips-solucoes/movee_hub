# Gates - chat-motorista

## 1.5.3 (onda 009)
- `cd app_homologacao/backend && npm test`: 2411 pass / 0 fail (baseline 2406 + testes da FASE 1; `hub-imagem-unit` removido).
- pretest (verificador de orfaos): ok.

## 3.1 (onda 009)
- hub-cmv-client-unit: 13 pass; npm test 2424 pass / 0 fail; test:hub:unit 1687 pass.
- Controle negativo (guarda anti-oco: padrao conferido ausente antes de medir): assinaturaConfere sempre true -> 1 falha; G-HTTPS desligado -> 1 falha.

## 4.1 (onda 010)
- hub-cmv-contato-sync-unit: 17 pass; `npm test` (backend): 2441 pass / 0 fail, verificador de orfaos ok.
- Worker so sobe com tick em try/catch no server.js; cliente CMV desligado => 0 chamadas ao banco.

## FASE 5 (2026-12-07)
- 5.1.1: o proxy `V/app/api/[...path]/route.ts` manda `/v1/*` para `HUB_BACKEND_URL` e repassa cabeçalhos + corpo por `req.text()` (JSON vai pelo ramo de texto) — o prefixo `/api/v1/integracoes/cmv/webhook` chega igual ao das demais rotas `/api/v1/*`.
- B `npm test`: 2461 pass / 0 fail, verificador de órfãos exit 0; `npm run test:hub:unit`: 1724 pass / 0 fail.
- Novos: `hub-cmv-webhook-unit` (10), `hub-chat-app-rotas-unit` (10). Env CMV_* acrescentado aos 3 `.env.hub.*.example` e repassado (vazio) no backend dos compose test/homolog.
