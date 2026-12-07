# 8.1 Integracao (hub-chat-motorista-integration.sh)

Data: 2026-12-07. Stack efemero hub-test-chatint-*, CMV_API_BASE_URL vazio, Token da Empresa aleatorio do run (nao impresso).

```
=== df -h / e swap ANTES ===
Filesystem      Size  Used Avail Use% Mounted on
/dev/sda1       150G  123G   21G  86% /
df -h / antes do build do frontend_v2:
Filesystem      Size  Used Avail Use% Mounted on
/dev/sda1       150G  123G   21G  86% /
PASS: webhook pelo proxy: aviso assinado -> 200 push
PASS: webhook: 1 Aviso, 1 NotificacaoMotorista (link /chat) e 1 evento gravado
PASS: webhook: mesmo aviso de novo -> repetido (sem Aviso novo)
PASS: webhook: 1 byte alterado -> 401 e 0 linha nova em CmvWebhookEvento
PASS: webhook: sem cabecalho de assinatura -> 401
PASS: webhook: fromMe:false assinado -> registrado, sem Aviso novo
PASS: GET /hub/chat-app sem CMV -> 503 CMV_DESLIGADO
PASS: log do backend: sem TOKEN-FALSO, token da empresa, telefone nem CPF
CHAT-MOTORISTA-INTEGRATION: PASS=8 FAIL=0
=== df -h / DEPOIS ===
Filesystem      Size  Used Avail Use% Mounted on
/dev/sda1       150G  123G   21G  86% /
```

Achados do driver: o backend cacheia modulos/entidade (reiniciar apos o seed, antes do frontend subir); a entidade ativa vem de POST /me/entidade; o grupo Movee e resolvido pela empresa 6.
