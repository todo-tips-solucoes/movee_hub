# Quickstart — chat-motorista

## Testes locais (sem CMV real, sem produção)

```bash
cd /var/lib/envioMassa_homologacao/app_homologacao/backend && npm test          # inclui o verificador de órfãos (pretest)
cd /var/lib/envioMassa_homologacao/app_homologacao/frontend_motorista && npm test && npx tsc --noEmit && npm run lint
cd /var/lib/envioMassa_homologacao/app_homologacao/frontend_v2 && npx vitest run && npx tsc --noEmit && npm run lint
cd /var/lib/envioMassa_homologacao && infra/hub/testes/hub-chat-motorista-db.sh          # migration 0136 em hub-test-*
cd /var/lib/envioMassa_homologacao && infra/hub/testes/hub-chat-motorista-integration.sh # webhook assinado via proxy
cd /var/lib/envioMassa_homologacao && infra/hub/testes/hub-chat-motorista-e2e-browser.sh # Playwright (container oficial)
python3 /root/.claude/plugins/marketplaces/chatmasterveloz/skills/cmv-painel-css-js/scripts/conferir_seletores.py \
  /var/lib/envioMassa_homologacao/infra/cmv/chat-externo-app-motorista.css
```

Assinar um aviso de teste (sem rede externa): `node -e` com `crypto.createHmac('sha256', CHAVE).update(corpo).digest('hex')`
e cabeçalho `x-assinatura-conexao: sha256=<hex>` — é o que o driver de integração faz.

## Produção (só pelo operador, 5 gates)

| Parada | O quê |
|---|---|
| P1 | **FEITA em 2026-12-07 (operador):** conexão "App Motoristas", id 161, canal `externalchat_inc`, hoje com 5 setores e sem saudação; o token gerado é o da **CONEXÃO** (vai em `CMV_CHAT_TOKEN`), não o Token da Empresa. Pendente dela: link de entrada `e=` e conferência de página de entrada / "Prefiro não informar meu telefone". Original: CMV: criar conexão Chat Externo "App Motorista"; campo **Token** da conexão; página de entrada ligada; desligar "Prefiro não informar meu telefone"; copiar o link de entrada (`e=`). |
| P2 | **Token da Empresa (HMAC do webhook, `CMV_EMPRESA_TOKEN`) AINDA NÃO FOI GERADO** (2026-12-07); webhook da conexão também pendente. CMV: Configurações › Token da Empresa → gerar (derruba o anterior — F14; conferir se outra integração usa — inferência do Opus (2026-12-07), a confirmar pelo operador: o envio em massa da Movee usa token de CONEXÃO, então gerar o Token da Empresa não deve afetá-lo); conexão › aba Integrações › **Webhook** = `https://app.moveelog.com.br/api/v1/integracoes/cmv/webhook`. |
| P3 | Serviço backend: `CMV_API_BASE_URL`, `CMV_CHAT_TOKEN`, `CMV_EMPRESA_TOKEN`, `CMV_ALERTA_EMAIL` (segredos só na config do serviço). Build do `frontend_motorista` com `NEXT_PUBLIC_CHAT_EXTERNO_URL` = link `e=`. Abrir "Chat do app" no hub: setores listados (L5); salvar 1 setor; mandar mensagem pela página com um telefone de teste cadastrado e conferir contato (L3) e push. |
| P4 | Colar `infra/cmv/chat-externo-app-motorista.css` no campo "CSS do Chat Externo" (não no "CSS desta empresa"); conferir entrada `e=` e conversa `h=` no celular (L6/D4). |
| P5 | Migration `0136` no `hub_homolog` (pg_dump antes) e deploy backend + frontend_v2 + frontend_motorista com `service update --image`; anotar rollback; prova de bundle. Inserir `ModuloEntidade` do `chat_app` para a entidade Movee. |
| P6 | `SELECT hub_cmv_contato_carga_inicial();` e acompanhar no painel. |

> D1: na P3 conferir também o toque no push no celular — hoje abre `/avisos/<id>` (o `sw.ts` ignora o link); a lista de notificações do app já navega a `/chat`.
