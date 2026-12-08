# Rascunho do PR - chat-motorista (nao aberto; autorizacao por etapa)

Titulo: `feat(chat-motorista): chat do motorista pelo Chat Externo do CMV (card, tela do hub, webhook, push)`

## O que muda
- **App do motorista**: card "Fale com a Movee" na home (abre `NEXT_PUBLIC_CHAT_EXTERNO_URL` em nova aba; some sem URL https) e rota `/chat` (D1: destino do link do push; redireciona ao Chat Externo ou mostra estado vazio).
- **Hub**: tela "Chat do app" (`/hub/dashboard/chat_app`, modulo `chat_app`, permissao `chat_app.configurar`): setores da conexao, saudacao e saude da fila de contatos.
- **Backend**: cliente da API do CMV (HTTPS obrigatorio), worker que pre-cria o contato (nome + CPF) de cada motorista do grupo Movee, rota `GET/PUT /api/v1/hub/chat-app`, webhook `POST /api/v1/integracoes/cmv/webhook` (HMAC com o Token da Empresa, corpo bruto, dedupe por `eventoId`) que dispara o push "Nova resposta no chat".
- **Banco**: migration `0136` (aditiva, idempotente): `ChatAppConfig`, `ContaMotoristaCmv` (outbox), `CmvSyncControle`, `CmvWebhookEvento`, RPCs SECURITY DEFINER, RBAC do modulo; `notificacaomotorista_link_chk` recriada (padrao 0127) com `/chat`.
- **CSS** do canal Chat Externo em `infra/cmv/chat-externo-app-motorista.css` (colado pelo operador).
- **Revertido da FASE 1**: extracao de `lib/imagem` sem consumidor (commit `580066f`); fica `hub-rota` e as claims do chat.

## Riscos aceitos (spec §Riscos)
- Telefone digitado na pagina do CMV nao e verificado (decisao 15).
- Token da Empresa na configuracao do servico, so para conferir assinatura (decisao 16).
- Formatos de resposta do CMV nao documentados (L5) e casamento do contato pela entrada (L3): conferidos no teste do operador (P3).
- O CPF sai para o CMV so pelo worker, com claim propria (revoga, so para este processamento, a regra "CPF nunca sai por API" da 0085).

## Verificacao (numeros em `evidencias/gates.md`)
- Backend `npm test` 2461 pass / 0 fail (verificador de orfaos exit 0); `test:hub:unit` 1724 / 0.
- App motorista: 160 pass, `tsc` 0. Hub: vitest 117 arquivos / 1219 testes, `tsc` 0, lint = baseline (0 erro novo).
- Drivers em banco/stack efemero: `hub-chat-motorista-db.sh` 77 PASS; `hub-chat-motorista-integration.sh` 8 PASS (webhook pelo proxy do frontend_v2); `hub-chat-app-e2e-browser.sh` 6 passed (axe AA); `hub-chat-motorista-app-e2e-browser.sh` 4 passed (build com e sem a URL).
- Controle negativo com guarda anti-oco para todos os `G-*` e para a allowlist do link (`evidencias/controle-negativo.md`).
- gitleaks `main..HEAD`: sem achados.

## Revisao adversarial independente (evidencias/revisao.md)
0 bloqueantes. Corrigidos: A1 (alerta duplicado por lease novo a cada tick) e A2 (ciclo encerrava com lote parcial). Dividas declaradas: A3 (circuit breaker/reprocesso quando o CMV cai por horas), A4 (contato_ref obsoleto), A5, A6, A8.

## Fora do escopo
- Tela propria de conversa, mensagens/fotos no hub, simulador do CMV (decisao 13).

## D1-D4
- **D1** push grava `link='/chat'` e o app tem `/chat`; a lista de notificacoes do app navega a `/chat`. **D1b:** o toque no push do SO abre o `link` do aviso: o worker coloca `link` no payload (`{avisoId,titulo,corpo,link?}`, lido de `NotificacaoMotorista.link` pela migration aditiva `0137`, so ao claim do worker e so as colunas `aviso_id`/`link`) e o `sw.ts` o usa se passar na MESMA allowlist do app (`linkPermitido`), senao `/avisos/<id>`. Sem a 0137 aplicada o worker segue sem link (payload de antes).
- **D2** subtitulo do card: "Converse com as equipes da Movee".
- **D3** telefone em mais de uma conta: sem push (`ambiguo`, contado na saude).
- **D4** depende da conferencia do operador no painel do CMV (L6).

## Antes do deploy (paradas do operador, nao executadas)
P1 conexao/webhook, P2 Token da Empresa, P3 segredos `CMV_*` + build do app com a URL, P4 CSS, P5 merge antes do deploy + migration 0136 (pg_dump antes) + 3 imagens `<rotulo>-<sha7>` + `ModuloEntidade` do `chat_app`, P6 carga inicial.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
