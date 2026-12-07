# Contrato — `POST /api/v1/integracoes/cmv/webhook` (`routes/cmv-webhook.js`)

Recebe o **Webhook da Conexão** App Motorista (F12) e dispara o push "Nova resposta no chat"
(decisão 16). Rota pública (sem cookie), montada em `server.js` **antes** de `app.use(express.json())`
(linha ~233; depois dela o corpo já foi consumido) com `express.raw({ type: 'application/json',
limit: '1mb' })` só nela — o HMAC é do corpo bruto.

URL que o operador cadastra no CMV: `https://app.moveelog.com.br/api/v1/integracoes/cmv/webhook` — passa
pelo proxy do `frontend_v2` (`app/api/[...path]/route.ts`), que repassa os cabeçalhos (inclusive
`x-assinatura-conexao`) e o corpo por `req.text()` (UTF-8 sem perda para JSON). O driver de integração
prova a assinatura atravessando o proxy (tasks 7.1).

## Sequência

1. `CMV_EMPRESA_TOKEN` ausente → `503` (log único `[cmv-webhook] desligado: sem_chave`).
2. `x-assinatura-conexao` confere com `'sha256=' + HMAC-SHA256(corpoBruto, CMV_EMPRESA_TOKEN)` hex por
   `crypto.timingSafeEqual` (tamanhos diferentes → compara contra buffer do mesmo tamanho e recusa, sem
   atalho) — `// guarda:G-WEBHOOK-AUTH`. Falha → `401`, sem ler o corpo.
3. `JSON.parse`; inválido → `400`. Daqui em diante só se leem **estes** campos; o objeto parseado
   não é guardado, devolvido nem logado (traz o token da conexão — F12):
   - `eventoId` (string 1..100) — ausente → `200 {resultado:'ignorado'}` (nada a deduplicar).
   - `push = fromMe === true && mensagem é objeto não-array && mensagem.userId != null` (R7, L4).
   - `sender` → `variantesTelefoneBR(sender)` (só dígitos; 12 ou 13 dígitos com DDI 55 → as duas
     formas, com e sem o 9 após o DDD; fora disso → `[]` e `push=false`).
4. RPC `hub_cmv_webhook_registrar(eventoId, telefones, push)` com JWT `cmvWebhook: true` (único emissor).
5. Responde `200 { resultado }` (`repetido|registrado|sem_vinculo|ambiguo|cooldown|push|ignorado`).
   Erro do banco → `500` (o CMV guarda a entrega por 7 dias — F13; reenvio manual fora do escopo).

Log por aviso, só: `[cmv-webhook] resultado=<r>`. Limite de taxa: o do `express-rate-limit` já usado no
backend, 600 req/min por IP nesta rota (o HMAC é a defesa; o limite só protege CPU).

## Testes de contrato (fixtures sintéticas, token trocado por `TOKEN-FALSO`)

Fixture base = exemplo `from_internal` de `API/api/webhooks-da-conexao.md` com `fromMe:true`,
`mensagem.userId: 5`. Casos: assinatura certa → RPC chamada com `push=true`; 1 byte alterado → 401 e
RPC não chamada; cabeçalho ausente/tamanho diferente → 401; `fromMe:false` → `push=false`;
`mensagem` lista (`start`) → `push=false`; `userId:null` → `push=false`; `sender` `5541999999999` →
`['5541999999999','554199999999']`; espião de log nunca recebe `TOKEN-FALSO`, `sender` nem `body`.
