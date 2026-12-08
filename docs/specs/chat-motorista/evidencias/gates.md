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

## FASE 8 / 9 (2026-12-07, onda 011)
- D1 (commit f01f6d3): backend `npm test` 2461 pass / 0 fail; M `npm test` 160 pass, `tsc` 0 erros; driver `hub-chat-motorista-db.sh` 77 PASS / 0 FAIL.
- 8.1 `hub-chat-motorista-integration.sh`: 8 PASS / 0 FAIL. 8.2.1 `hub-chat-app-e2e-browser.sh`: 6 passed (axe AA sem violacao). 8.2.2 `hub-chat-motorista-app-e2e-browser.sh`: 2 passed (build COM URL) + 2 passed (build SEM URL).
- 9.1 contra o baseline: B `npm test` 2461 pass / 0 fail, verificador de orfaos exit 0 (108 na suite + 16 que exigem ambiente = 124 arquivos), `test:hub:unit` 1724 pass / 0 fail; M `npm test` 160 pass (baseline 156 + 4), `tsc` 0 erros; V `vitest` 117 arquivos / 1219 testes / 0 falhas, `tsc` 0 erros, lint 29 problemas = 5 erros + 24 avisos = baseline (0 novo); `next build` de M e V ok (os dois builds rodaram nos drivers 8.1/8.2, inclusive M com e sem `NEXT_PUBLIC_CHAT_EXTERNO_URL`); detector impeccable (`--json`) sobre `app/(app)/chat/page.tsx`: `[]`; `conferir_seletores.py` exit 0 (FASE 7, em css.md); CSS: toda regra com o prefixo.
- 9.3: `git diff main...HEAD` sem token, Token da Empresa nem dado real (as ocorrencias de telefone/CPF sao sinteticas: `554199999999`, `12345678909`/`12345678900`, `TOKEN-FALSO`); `gitleaks detect --log-opts main..HEAD`: 26 commits, no leaks found; `console.*` nos arquivos cmv-*/cmv-webhook/hub-chat-app: 1 ocorrencia (`[cmv-sync] ciclo falhou`, mensagem fixa sem dados); webhook so loga `resultado=<r>`; varredura do log do backend no 8.1: 0 ocorrencias de token/telefone/CPF.
- Recursos: `df -h /` 22 GB livres (86%) antes da onda e 22 GB depois (builds de imagem e de frontends nao deixaram residuo: containers/volumes hub-test-* = 0).
- D1b (toque no push abre o link): backend `npm test` 2464 pass / 0 fail (verificador de orfaos exit 0; +3 testes do payload em `hub-push-worker-unit`, ja registrado); M `npm test` 162 pass / 0 fail, `tsc` 0 erros, `npm run build` (`next build --webpack`) ok; migration `0137` aplicada no hub-homolog (policy `notificacaomotorista_select_worker`, grant de coluna so `aviso_id`/`link`). Controle negativo: sem `linkPermitido` no `sw.ts` (padrao conferido ausente no arquivo) `app/sw.test.ts` = 1 falha; restaurado = 0. `df -h /` 22 GB livres antes e depois. Impeccable nao se aplica (sem UI).
