# 8.2 E2E de navegador

Data: 2026-12-07. Containers oficiais do Playwright; package-lock.json conferido intacto nos dois frontends.

## 8.2.1 Hub: tela Chat do app (hub-chat-app-e2e-browser.sh)
```
  ✓  1 [chromium] › tests/e2e-hub-chat-app/hub-chat-app.spec.ts:47:5 › lista os setores, alterna e só habilita Salvar com mudança; setor sem nome aparece para desmarcar (1.5s)
  ✓  2 [chromium] › tests/e2e-hub-chat-app/hub-chat-app.spec.ts:62:5 › saudação obrigatória desabilita Salvar (965ms)
  ✓  3 [chromium] › tests/e2e-hub-chat-app/hub-chat-app.spec.ts:71:5 › salvar envia exatamente {setorIds, saudacao} e mostra a confirmação (1.1s)
  ✓  4 [chromium] › tests/e2e-hub-chat-app/hub-chat-app.spec.ts:83:5 › 502 CMV_RECUSOU mostra o texto de recusa (1.0s)
  ✓  5 [chromium] › tests/e2e-hub-chat-app/hub-chat-app.spec.ts:90:5 › CMV fora do ar: aviso e Salvar desabilitado (898ms)
  ✓  6 [chromium] › tests/e2e-hub-chat-app/hub-chat-app.spec.ts:97:5 › axe: nenhuma violação WCAG A/AA (1.7s)
  6 passed (8.5s)
HUB-CHAT-APP-E2E-BROWSER: OK
```

## 8.2.2 App motorista: card e /chat (hub-chat-motorista-app-e2e-browser.sh; build COM e SEM NEXT_PUBLIC_CHAT_EXTERNO_URL)
```
  ✓  1 [chromium] › tests/e2e-motorista-chat/motorista-chat.spec.ts:32:7 › build COM a URL do chat › card visível com href exato, nova aba e noopener (568ms)
  ✓  2 [chromium] › tests/e2e-motorista-chat/motorista-chat.spec.ts:42:7 › build COM a URL do chat › /chat redireciona para a URL do chat (363ms)
  2 passed (1.8s)
  ✓  3 [chromium] › tests/e2e-motorista-chat/motorista-chat.spec.ts:54:7 › build SEM a URL do chat › card ausente na home (506ms)
  ✓  4 [chromium] › tests/e2e-motorista-chat/motorista-chat.spec.ts:61:7 › build SEM a URL do chat › /chat mostra o estado vazio com volta para /movimento (343ms)
  2 passed (1.5s)
HUB-CHAT-MOTORISTA-APP-E2E-BROWSER: OK
```

Achados do driver: o servidor do build anterior nao morria (pkill sem casar next-server) e a 2a rodada testava o build errado; agora ha guarda anti-oco (aborta se o servidor antigo continua vivo; padrao [n]ext-server contra auto-match do pgrep).
df -h / antes/depois dos builds: 21 GB livres antes e depois (86%).
