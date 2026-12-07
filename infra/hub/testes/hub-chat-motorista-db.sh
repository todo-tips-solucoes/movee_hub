#!/usr/bin/env bash
# =============================================================================
# hub-chat-motorista-db.sh — feature chat-motorista, FASE 2: prova EM BANCO da 0136.
# Stack EFEMERO (hub-test-*), aplica TODAS as migrations e exercita as RPCs como o PostgREST as chamaria
# (SET ROLE authenticated + claims). Stub nao ve gatilho: tudo aqui e Postgres de verdade. Nao toca producao.
#
# Cobre: idempotencia da 0136 · fila de contatos (gatilhos, carga, reivindicar, lease, registrar, backoff, erro) ·
# CPF so com a claim do worker · webhook (claim, dedupe, push, cooldown, ambiguo, sem vinculo) · config de setores.
#
# Controles negativos (so em stack de teste; guarda anti-oco ABORTA se a reversao nao aplicou):
#   CHAT_NEG=claim_cpf     -> G-CPF-CLAIM: reivindicar sem a checagem da claim
#   CHAT_NEG=claim_webhook -> G-WEBHOOK-CLAIM: webhook_registrar sem a checagem da claim
#   CHAT_NEG=idemp         -> G-IDEMP-WEBHOOK: dedupe do eventoId removido (sempre "inseriu")
#   CHAT_NEG=grupo         -> G-GRUPO: reivindicar sem o filtro de grupo Movee
# CHAT_REUSE=<projeto compose ja no ar e migrado> reaproveita o stack (so para desenvolver o driver).
# Uso: infra/hub/testes/hub-chat-motorista-db.sh
# =============================================================================
set -uo pipefail

HUB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${HUB_TEST_ENV:-/var/lib/hub_secrets/.env.hub.test}"
COMPOSE="$HUB_DIR/compose.hub.test.yml"
RUNID="$(date +%s)-$$"
PROJECT="${CHAT_REUSE:-hub-test-chatm-$RUNID}"
TMP="$(mktemp -d)"

. "$HUB_DIR/scripts/lib.sh"
DB_USER="$(get_var HUB_DB_USER "$ENV_FILE")"; DB_NAME="$(get_var HUB_DB_NAME "$ENV_FILE")"
[ -n "$DB_USER" ] && [ -n "$DB_NAME" ] || { echo "HUB_DB_USER/HUB_DB_NAME ausentes em $ENV_FILE" >&2; exit 2; }

dc() { docker compose -f "$COMPOSE" -p "$PROJECT" --env-file "$ENV_FILE" "$@"; }
cleanup() { [ -n "${CHAT_REUSE:-}" ] || dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

if [ -z "${CHAT_REUSE:-}" ]; then
  "$HUB_DIR/scripts/preflight.sh" -f "$COMPOSE" -p "$PROJECT" -e "$ENV_FILE" || { echo "preflight abortou"; exit 1; }
  echo "subindo db efemero ($PROJECT)..."
  dc up -d --wait db
  "$HUB_DIR/scripts/migrate.sh" -f "$COMPOSE" -p "$PROJECT" -e "$ENV_FILE" >"$TMP/migrate.log" 2>&1 \
    || { echo "FAIL: migrate"; tail -30 "$TMP/migrate.log"; exit 1; }
  grep -q "0136_chat_motorista.sql" "$TMP/migrate.log" || { echo "FAIL: 0136 nao aplicada"; exit 1; }
fi

psql_t() { dc exec -T db psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"; }
psql_relaxed() { dc exec -T db psql -U "$DB_USER" -d "$DB_NAME" "$@"; }

fails=0; passes=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS: $1"; passes=$((passes + 1)); else echo "FAIL: $1 (obtido='$2' esperado='$3')"; fails=$((fails + 1)); fi
}
# tok: primeiro token de erro de uma saida
tok() { printf '%s' "$1" | grep -oE 'ERROR:  [A-Z_]+$|violates check constraint "[a-z_]+"|permission denied[^"]*|violates row-level security' | head -1 | sed -e 's/^ERROR:  //' -e 's/^permission denied.*/permission denied/'; }
own() { psql_t -tAc "$1"; }

# as <claims-json> <sql>: como o PostgREST (ROLE authenticated + claims); commit; erros incluidos na saida
as() {
  psql_relaxed -tA 2>&1 <<SQL | grep -vE '^(BEGIN|COMMIT|ROLLBACK|SET)$' | grep -v '^$' | grep -vE '^(DETAIL|CONTEXT|HINT|LINE|QUERY)|^PL/pgSQL|^SQL (statement|function)'
BEGIN;
SELECT set_config('request.jwt.claims', '$1', true) \gset
SET ROLE authenticated;
$2
COMMIT;
SQL
}
WK='{"hub_cmv_sync_worker":true,"escopo":[]}'
WH='{"hub_cmv_webhook":true,"escopo":[]}'
MOT='{"motorista_cnpj":"91000000000001","escopo":[]}'
CARGA='{"hub_carga_inicial_worker":true,"escopo":[]}'
wk() { as "$WK" "$1"; }
wh() { as "$WH" "$1"; }

# --- controles negativos: reversao SO neste stack efemero, com guarda anti-oco -----------------
patch_fn() { # patch_fn <regprocedure> <sed-expr>
  psql_t -tA -c "SELECT pg_get_functiondef('$1'::regprocedure);" > "$TMP/fn.sql"
  cp "$TMP/fn.sql" "$TMP/fn.orig"
  sed -i "$2" "$TMP/fn.sql"
  cmp -s "$TMP/fn.orig" "$TMP/fn.sql" && { echo "ABORTA: patch_fn nao alterou $1 (controle negativo OCO)"; exit 1; }
  psql_t -q < "$TMP/fn.sql" >/dev/null
}
neg() { # neg <regprocedure> <sed> <padrao-que-deve-sumir>
  patch_fn "$1" "$2"
  own "SELECT pg_get_functiondef('$1'::regprocedure) ~ '$3'" | grep -q f || { echo "ABORTA: o padrao '$3' ainda esta no corpo vivo — controle OCO"; exit 1; }
  echo "NEG ${CHAT_NEG}: $1 sem '$3' (conferido no corpo vivo)"
}

# ============================ fixtures SINTETICAS ============================
# Empresa 9101 = grupo Movee (allowlist), 9102 = fora do grupo.
psql_t -q <<'SQL' >"$TMP/seed.log" 2>&1 || { echo "FAIL: seed"; cat "$TMP/seed.log"; exit 1; }
INSERT INTO "EmpresaGrupoMovee" (id_empresa) VALUES (9101) ON CONFLICT DO NOTHING;
INSERT INTO "Usuario" (email, senha_hash, nome) VALUES ('admc@example.com','x','Adm 9101'),('opc@example.com','x','Op 9101');
INSERT INTO "UsuarioEntidade" (usuario_id, empresa_id, papel_id, ativo) VALUES
  ((SELECT id FROM "Usuario" WHERE email='admc@example.com'), 9101, (SELECT id FROM "Papel" WHERE nome='admin_entidade'), true),
  ((SELECT id FROM "Usuario" WHERE email='opc@example.com'),  9101, (SELECT id FROM "Papel" WHERE nome='operador'), true);
INSERT INTO "ModuloEntidade" (modulo_id, empresa_id, ativo) SELECT m.id, 9101, true FROM "Modulo" m WHERE m.codigo = 'chat_app';

-- a conta QA semeada pelas migrations sai do cenario (contagens exatas abaixo)
UPDATE "Entregador" SET motorista_id = NULL WHERE motorista_id IN (SELECT id FROM "ContaMotorista" WHERE cnpj_prestador !~ '^91');
DELETE FROM "ContaMotorista" WHERE cnpj_prestador !~ '^91';
INSERT INTO "ContaMotorista" (cnpj_prestador, nome, telefone, ativo) VALUES
  ('91000000000001','Ana Teste','5541999990001', true),
  ('91000000000002','Bia Teste','5541999990002', true),
  ('91000000000003','Caio Fora','5541999990003', true),
  ('91000000000004','Duda Semtel',NULL,           true),
  ('91000000000005','Edu Inativo','5541999990005', false),
  ('91000000000006','Fabi Dupla','5541999990007', true),
  ('91000000000007','Gui Dupla','5541999990007', true),
  ('91000000000008','Hugo Solto','5541999990008', true);
INSERT INTO "Entregador" (id_empresa, id_externo, nome, motorista_id)
  SELECT CASE WHEN cm.cnpj_prestador = '91000000000003' THEN 9102 ELSE 9101 END, gen_random_uuid(), cm.nome, cm.id
    FROM "ContaMotorista" cm WHERE cm.cnpj_prestador <> '91000000000008' ORDER BY cm.id;
SQL
ADM="{\"sub\":\"$(own "SELECT id FROM \"Usuario\" WHERE email='admc@example.com'")\",\"empresa_ativa\":\"9101\",\"escopo\":[9101]}"
OPR="{\"sub\":\"$(own "SELECT id FROM \"Usuario\" WHERE email='opc@example.com'")\",\"empresa_ativa\":\"9101\",\"escopo\":[9101]}"
cid() { own "SELECT id FROM \"ContaMotorista\" WHERE cnpj_prestador='$1'"; }
sit() { own "SELECT situacao||'|'||prioridade FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$(cid "$1")"; }
fila() { own "SELECT situacao FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$(cid "$1")"; }
agora_ja() { own "UPDATE \"ContaMotoristaCmv\" SET proxima_tentativa_em = now() - interval '1 second'" >/dev/null; }
libera_ciclo() { own "UPDATE \"CmvSyncControle\" SET lease_token=NULL, lease_ate=NULL WHERE id=1" >/dev/null; }
L1='11111111-1111-1111-1111-111111111111'
L2='22222222-2222-2222-2222-222222222222'
A=91000000000001; B=91000000000002; C=91000000000003; D=91000000000004; E=91000000000005; F=91000000000006; G=91000000000007; H=91000000000008

# ============================ 2.4.2 idempotencia ============================
psql_t -q -f - < "$HUB_DIR/migrations/0136_chat_motorista.sql" >"$TMP/reapply.log" 2>&1
check "idempotencia: 0136 aplicada de novo sem erro" "$(grep -c 'ERROR' "$TMP/reapply.log")" "0"
check "idempotencia: SchemaMigration tem 1 linha da 0136" "$(own "SELECT count(*) FROM \"SchemaMigration\" WHERE nome LIKE '0136%'")" "1"
check "seed: ChatAppConfig e CmvSyncControle com 1 linha" "$(own "SELECT (SELECT count(*) FROM \"ChatAppConfig\")||'|'||(SELECT count(*) FROM \"CmvSyncControle\")")" "1|1"

# controles negativos entram DEPOIS da reaplicacao da 0136 (que restauraria o corpo original)
case "${CHAT_NEG:-}" in
  claim_cpf)     neg 'hub_cmv_contato_reivindicar(uuid,integer)' '/G-CPF-CLAIM/s/IF NOT hub_jwt_cmv_sync_worker()/IF false/' 'IF NOT hub_jwt_cmv_sync_worker';;
  claim_webhook) neg 'hub_cmv_webhook_registrar(text,text[],boolean)' '/G-WEBHOOK-CLAIM/s/IF NOT hub_jwt_cmv_webhook()/IF false/' 'IF NOT hub_jwt_cmv_webhook';;
  idemp)         neg 'hub_cmv_webhook_registrar(text,text[],boolean)' '/G-IDEMP-WEBHOOK/s/ON CONFLICT DO NOTHING/ON CONFLICT (evento_id) DO UPDATE SET recebido_em = now()/' 'ON CONFLICT DO NOTHING; -- guarda:G-IDEMP';;
  grupo)         neg 'hub_cmv_contato_reivindicar(uuid,integer)' '/G-GRUPO/s/IF NOT hub_cnpj_do_grupo_movee(r.cnpj_prestador)/IF false/' 'IF NOT hub_cnpj_do_grupo_movee';;
esac

# ============================ 2.4.3 fila ============================
check "gatilho: INSERT direto em ContaMotorista -> pendente prioridade 1" "$(sit $A)" "pendente|1"
check "gatilho: conta sem Entregador tambem entra na fila" "$(sit $H)" "pendente|1"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='sincronizado', prioridade=0, tentativas=3 WHERE conta_motorista_id=$(cid $A)" >/dev/null
own "UPDATE \"ContaMotorista\" SET atualizado_em = now() WHERE cnpj_prestador='$A'" >/dev/null
check "gatilho: UPDATE de OUTRA coluna nao enfileira" "$(sit $A)" "sincronizado|0"
own "UPDATE \"ContaMotorista\" SET nome='Ana Teste Nova' WHERE cnpj_prestador='$A'" >/dev/null
check "gatilho: UPDATE de nome -> pendente, prioridade 1, tentativas 0" "$(sit $A)|$(own "SELECT tentativas FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$(cid $A)")" "pendente|1|0"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='sincronizado' WHERE conta_motorista_id=$(cid $A)" >/dev/null
own "UPDATE \"ContaMotorista\" SET telefone='5541999990011' WHERE cnpj_prestador='$A'" >/dev/null
check "gatilho: UPDATE de telefone -> pendente" "$(fila $A)" "pendente"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='sincronizado' WHERE conta_motorista_id=$(cid $B)" >/dev/null
ENT_B="$(own "SELECT id FROM \"Entregador\" WHERE motorista_id=$(cid $B)")"
check "gravar CPF pelo worker da carga devolve true" "$(as "$CARGA" "SELECT hub_entregador_documento_gravar($ENT_B, '12345678909', 'CARGA_INICIAL');")" "t"
check "gatilho: CPF gravado por hub_entregador_documento_gravar -> pendente" "$(fila $B)" "pendente"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='sincronizado' WHERE conta_motorista_id=$(cid $B)" >/dev/null
own "UPDATE \"Entregador\" SET motorista_id = NULL WHERE motorista_id=$(cid $H)" >/dev/null
own "INSERT INTO \"Entregador\" (id_empresa, id_externo, nome, motorista_id) VALUES (9101, gen_random_uuid(), 'Hugo Solto', NULL)" >/dev/null
own "UPDATE \"ContaMotoristaCmv\" SET situacao='sincronizado' WHERE conta_motorista_id=$(cid $H)" >/dev/null
own "UPDATE \"Entregador\" SET motorista_id=$(cid $H) WHERE nome='Hugo Solto' AND motorista_id IS NULL" >/dev/null
check "gatilho: vinculo tardio de Entregador.motorista_id -> pendente" "$(fila $H)" "pendente"
own "DELETE FROM \"ContaMotoristaCmv\"" >/dev/null
check "carga inicial: contas sem linha entram com prioridade 0 (8 contas)" "$(own "SELECT hub_cmv_contato_carga_inicial()")|$(own "SELECT count(*) FILTER (WHERE prioridade=0) FROM \"ContaMotoristaCmv\"")" "8|8"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='sincronizado', prioridade=1 WHERE conta_motorista_id=$(cid $A)" >/dev/null
check "carga inicial: 2a chamada nao toca existentes (0 novas, A segue sincronizado/1)" "$(own "SELECT hub_cmv_contato_carga_inicial()")|$(sit $A)" "0|sincronizado|1"
# prioridade: B vira 1 (alteracao) e deve sair antes das 0
own "UPDATE \"ContaMotorista\" SET nome='Bia Nova' WHERE cnpj_prestador='$B'" >/dev/null
agora_ja; libera_ciclo
R1="$(wk "SELECT conta_motorista_id FROM hub_cmv_contato_reivindicar('$L1', 50);")"
check "reivindicar: prioridade 1 (B) vem antes das de carga (prioridade 0)" "$(printf '%s\n' "$R1" | head -1)" "$(cid $B)"
check "reivindicar: so as elegiveis voltam (B, F, G, H com telefone+grupo; A sincronizada fica) = 4" "$(printf '%s\n' "$R1" | grep -c .)" "4"
check "reivindicar: C fora do grupo -> inelegivel; D sem telefone -> sem_telefone; E inativa -> inelegivel" "$(fila $C)|$(fila $D)|$(fila $E)" "inelegivel|sem_telefone|inelegivel"
check "reivindicar: devolvidas ficam processando" "$(fila $B)|$(fila $F)" "processando|processando"
check "reivindicar: 2a chamada, outro token, durante o lease -> vazio" "$(wk "SELECT count(*) FROM hub_cmv_contato_reivindicar('$L2', 50);")" "0"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='pendente', lease_token=NULL, lease_ate=NULL WHERE conta_motorista_id=$(cid $B)" >/dev/null
check "reivindicar: mesmo token continua o ciclo e devolve o proximo lote" "$(wk "SELECT cpf FROM hub_cmv_contato_reivindicar('$L1', 50) WHERE conta_motorista_id=$(cid $B);")" "12345678909"
# registrar
wk "SELECT hub_cmv_contato_registrar($(cid $B), '$L2', 'sincronizado', 'ct-1', true, NULL);" >/dev/null
check "registrar: lease errado -> nada muda (B segue processando)" "$(fila $B)" "processando"
wk "SELECT hub_cmv_contato_registrar($(cid $B), '$L1', 'sincronizado', 'ct-1', true, NULL);" >/dev/null
check "registrar: sucesso -> sincronizado, contato_ref e cpf_pendente gravados" "$(own "SELECT situacao||'|'||contato_ref||'|'||cpf_pendente||'|'||tentativas FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$(cid $B)")" "sincronizado|ct-1|true|0"
# reprocessar: alteracao durante processando
own "UPDATE \"ContaMotorista\" SET nome='Fabi Nova' WHERE cnpj_prestador='$F'" >/dev/null
check "gatilho em processando: so marca reprocessar (situacao nao muda)" "$(own "SELECT situacao||'|'||reprocessar FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$(cid $F)")" "processando|true"
wk "SELECT hub_cmv_contato_registrar($(cid $F), '$L1', 'sincronizado', NULL, false, NULL);" >/dev/null
check "registrar com reprocessar -> volta a pendente (nao sincronizado)" "$(own "SELECT situacao||'|'||reprocessar FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$(cid $F)")" "pendente|false"
# backoff e 8a falha
FF=$(cid $G)
for i in 1 2 3 4 5 6 7; do
  own "UPDATE \"ContaMotoristaCmv\" SET situacao='processando', lease_token='$L1', lease_ate=now()+interval '60 s' WHERE conta_motorista_id=$FF" >/dev/null
  wk "SELECT hub_cmv_contato_registrar($FF, '$L1', 'falha', NULL, false, 'CMV_INDISPONIVEL');" >/dev/null
done
check "falha 1..7: segue pendente com tentativas=7 e backoff <= 1 h" "$(own "SELECT situacao||'|'||tentativas||'|'||(proxima_tentativa_em <= now() + interval '1 hour 1 minute')::text FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$FF")" "pendente|7|true"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='processando', lease_token='$L1' WHERE conta_motorista_id=$FF" >/dev/null
wk "SELECT hub_cmv_contato_registrar($FF, '$L1', 'falha', NULL, false, 'CMV_INDISPONIVEL');" >/dev/null
check "8a falha -> erro" "$(fila $G)" "erro"
own "UPDATE \"ContaMotoristaCmv\" SET situacao='processando', lease_token='$L1', tentativas=0 WHERE conta_motorista_id=$(cid $H)" >/dev/null
wk "SELECT hub_cmv_contato_registrar($(cid $H), '$L1', 'falha', NULL, false, 'CONTATO_SEM_ID');" >/dev/null
check "CONTATO_SEM_ID -> erro direto (sem esperar 8 falhas)" "$(fila $H)" "erro"
own "UPDATE \"ContaMotorista\" SET nome='Gui Reprocessa' WHERE cnpj_prestador='$G'" >/dev/null
check "reprocessar: alteracao em conta com erro volta a pendente, tentativas 0" "$(fila $G)|$(own "SELECT tentativas FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=$FF")" "pendente|0"

# ============================ 2.4.4 CPF ============================
check "CPF: reivindicar sem claim -> 42501" "$(tok "$(as '{"escopo":[]}' "SELECT * FROM hub_cmv_contato_reivindicar('$L1', 5);")")" "PERMISSAO_NEGADA"
check "CPF: reivindicar com claim motorista_cnpj -> 42501" "$(tok "$(as "$MOT" "SELECT * FROM hub_cmv_contato_reivindicar('$L1', 5);")")" "PERMISSAO_NEGADA"
check "CPF: SELECT direto em ContaMotoristaCmv como authenticated -> negado" "$(tok "$(as "$ADM" 'SELECT * FROM "ContaMotoristaCmv";')")" "permission denied"
check "CPF: SELECT direto em CmvWebhookEvento como authenticated -> negado" "$(tok "$(as "$ADM" 'SELECT * FROM "CmvWebhookEvento";')")" "permission denied"
check "CPF: SELECT direto em EntregadorDocumento segue negado" "$(tok "$(as "$ADM" 'SELECT cpf FROM "EntregadorDocumento";')")" "permission denied"
SAUDE="$(wk "SELECT hub_cmv_saude();")"
check "saude: so numeros e carimbos (sem nome/CPF/telefone/CNPJ/12345678909)" "$(printf '%s' "$SAUDE" | grep -ciE '"(nome|cpf|telefone|cnpj[a-z_]*)"|12345678909|9100000|55419999')" "0"
check "saude: devolve as 9 chaves publicas" "$(printf '%s' "$SAUDE" | jq -r '[.pendentes,.comErro,.semTelefone,.cpfPendente,.sincronizados,.pedidoMaisAntigoEm,.webhookUltimoEm,.pushSemVinculo,.pushAmbiguo]|map(type)|join(",")')" "number,number,number,number,number,string,null,number,number"
check "saude: sem claim e sem permissao (operador) -> 42501" "$(tok "$(as "$OPR" 'SELECT hub_cmv_saude();')")" "PERMISSAO_NEGADA"
check "saude: admin com chat_app.configurar le" "$(as "$ADM" 'SELECT hub_cmv_saude() IS NOT NULL;')" "t"

# ============================ 2.4.5 webhook ============================
own "UPDATE \"ContaMotoristaCmv\" SET ultimo_push_em = NULL" >/dev/null
AV0="$(own "SELECT count(*) FROM \"Aviso\"")"
check "webhook: sem claim -> 42501" "$(tok "$(as '{"escopo":[]}' "SELECT hub_cmv_webhook_registrar('ev-x', ARRAY['5541999990011'], true);")")" "PERMISSAO_NEGADA"
check "webhook: claim do worker NAO vale para o webhook" "$(tok "$(wk "SELECT hub_cmv_webhook_registrar('ev-x', ARRAY['5541999990011'], true);")")" "PERMISSAO_NEGADA"
check "webhook: 1o eventoId -> push" "$(wh "SELECT hub_cmv_webhook_registrar('ev-1', ARRAY['5541999990011','554199990011'], true);")" "push"
check "webhook: mesmo eventoId de novo -> repetido" "$(wh "SELECT hub_cmv_webhook_registrar('ev-1', ARRAY['5541999990011'], true);")" "repetido"
check "webhook: 1 Aviso e 1 NotificacaoMotorista com o texto do push" "$(own "SELECT (SELECT count(*) FROM \"Aviso\")-$AV0")|$(own "SELECT titulo FROM \"NotificacaoMotorista\" WHERE cnpj_prestador='$A' ORDER BY id DESC LIMIT 1")" "1|Nova resposta no chat"
# ---- D1: link '/chat' (allowlist de NotificacaoMotorista.link) ----
NID="$(own "SELECT id FROM \"NotificacaoMotorista\" WHERE cnpj_prestador='$A' ORDER BY id DESC LIMIT 1")"
check "push: NotificacaoMotorista.link = /chat" "$(own "SELECT link FROM \"NotificacaoMotorista\" WHERE id=$NID")" "/chat"
LNK() { tok "$(own "UPDATE \"NotificacaoMotorista\" SET link='$1' WHERE id=$NID" 2>&1 || true)"; }
check "link: /chat aceito pela allowlist" "$(LNK '/chat')" ""
check "link: /chat/1 recusado (so o caminho exato)" "$(LNK '/chat/1')" 'violates check constraint "notificacaomotorista_link_chk"'
check "link: /admin recusado" "$(LNK '/admin')" 'violates check constraint "notificacaomotorista_link_chk"'
check "link: https externo recusado" "$(LNK 'https://evil.example/chat')" 'violates check constraint "notificacaomotorista_link_chk"'
# controle negativo (so neste stack efemero), guarda anti-oco: sem '/chat' na allowlist o '/chat' TEM de ser recusado
CHK_DEF="$(own "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='notificacaomotorista_link_chk'")"
own "ALTER TABLE \"NotificacaoMotorista\" DROP CONSTRAINT notificacaomotorista_link_chk; ALTER TABLE \"NotificacaoMotorista\" ADD CONSTRAINT notificacaomotorista_link_chk CHECK (link IS NULL OR link IN ('/adiantamento','/conta-bancaria','/repasse') OR link ~ '^/adiantamento/[0-9]+\$' OR link ~ '^/avisos/[0-9]+\$' OR link ~ '^/campanhas/[0-9]+\$') NOT VALID" >/dev/null 2>&1
if own "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='notificacaomotorista_link_chk'" | grep -q "'/chat'"; then
  echo "FAIL: controle negativo do link nao aplicou (guarda anti-oco)"; fails=$((fails + 1))
else
  check "controle negativo: sem /chat na allowlist, /chat e recusado" "$(LNK '/chat')" 'violates check constraint "notificacaomotorista_link_chk"'
fi
own "ALTER TABLE \"NotificacaoMotorista\" DROP CONSTRAINT notificacaomotorista_link_chk; ALTER TABLE \"NotificacaoMotorista\" ADD CONSTRAINT notificacaomotorista_link_chk CHECK ($(printf '%s' "$CHK_DEF" | sed -e 's/^CHECK (//' -e 's/)$//'))" >/dev/null 2>&1
check "controle negativo: allowlist restaurada (igual a antes)" "$(own "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='notificacaomotorista_link_chk'")" "$CHK_DEF"
check "webhook: p_push=false -> registrado e 0 Aviso novo" "$(wh "SELECT hub_cmv_webhook_registrar('ev-2', ARRAY['5541999990011'], false);")|$(own "SELECT (SELECT count(*) FROM \"Aviso\")-$AV0")" "registrado|1"
check "webhook: 2o push da mesma conta em < 2 min (outro eventoId) -> cooldown" "$(wh "SELECT hub_cmv_webhook_registrar('ev-3', ARRAY['5541999990011'], true);")" "cooldown"
check "webhook: telefone de 2 contas -> ambiguo e push_ambiguo+1" "$(wh "SELECT hub_cmv_webhook_registrar('ev-4', ARRAY['5541999990007'], true);")|$(own "SELECT push_ambiguo FROM \"CmvSyncControle\"")" "ambiguo|1"
check "webhook: telefone sem conta -> sem_vinculo e push_sem_vinculo+1" "$(wh "SELECT hub_cmv_webhook_registrar('ev-5', ARRAY['5541900000000'], true);")|$(own "SELECT push_sem_vinculo FROM \"CmvSyncControle\"")" "sem_vinculo|1"
check "webhook: conta inativa -> sem_vinculo" "$(wh "SELECT hub_cmv_webhook_registrar('ev-6', ARRAY['5541999990005'], true);")" "sem_vinculo"
check "webhook: conta fora do grupo -> sem_vinculo" "$(wh "SELECT hub_cmv_webhook_registrar('ev-7', ARRAY['5541999990003'], true);")" "sem_vinculo"
check "webhook: conta sem Entregador -> sem_vinculo" "$(own "UPDATE \"Entregador\" SET motorista_id=NULL WHERE motorista_id=$(cid $B)" >/dev/null; wh "SELECT hub_cmv_webhook_registrar('ev-8', ARRAY['5541999990002'], true);")" "sem_vinculo"
check "webhook: webhook_ultimo_em atualizado" "$(own "SELECT (webhook_ultimo_em > now() - interval '1 minute')::text FROM \"CmvSyncControle\"")" "true"
check "webhook: eventoId vazio -> CHECK" "$(wh "SELECT hub_cmv_webhook_registrar('', ARRAY['5541999990011'], true);" | grep -c 'check constraint')" "1"
check "webhook: hub_notificacao_enfileirar de 8 args intacto (chamador antigo grava NotificacaoMotorista)" "$(own "SELECT hub_notificacao_enfileirar(9101,'individual',ARRAY[1],ARRAY['$A'],'sistema','T','C',NULL) IS NOT NULL;")|$(own "SELECT count(*) FROM \"NotificacaoMotorista\" WHERE titulo='T' AND cnpj_prestador='$A'")" "t|1"
check "expurgo: sem claim -> 42501; evento > 7 dias some, recente fica" "$(tok "$(as "$ADM" 'SELECT hub_cmv_expurgar();')")|$(own "UPDATE \"CmvWebhookEvento\" SET recebido_em = now() - interval '8 days' WHERE evento_id='ev-1'" >/dev/null; wk "SELECT hub_cmv_expurgar();")|$(own "SELECT count(*) FROM \"CmvWebhookEvento\" WHERE evento_id IN ('ev-1','ev-2')")" "PERMISSAO_NEGADA|1|1"
libera_ciclo
own "UPDATE \"CmvSyncControle\" SET lease_token='$L1', lease_ate=now()+interval '60 s'" >/dev/null
wk "SELECT hub_cmv_alerta_registrar('$L1', 'webhook', 0);" >/dev/null
wk "SELECT hub_cmv_alerta_registrar('$L1', 'erro', 7);" >/dev/null
check "alerta_registrar: carimbos e quantidade gravados com o lease do ciclo" "$(own "SELECT (alerta_webhook_em IS NOT NULL)::text||'|'||(alerta_erro_em IS NOT NULL)::text||'|'||alerta_erro_qtd FROM \"CmvSyncControle\"")" "true|true|7"
check "alerta_registrar: motivo invalido -> VALIDACAO" "$(tok "$(wk "SELECT hub_cmv_alerta_registrar('$L1', 'x', 0);")")" "VALIDACAO"

# ============================ 2.4.6 config ============================
check "config: operador sem permissao -> 42501 (ler e salvar)" "$(tok "$(as "$OPR" 'SELECT hub_chat_app_config();')")|$(tok "$(as "$OPR" "SELECT hub_chat_app_config_salvar(ARRAY[3], 'oi');")")" "PERMISSAO_NEGADA|PERMISSAO_NEGADA"
for caso in "ARRAY[3,3]|'oi'" "ARRAY[-1]|'oi'" "ARRAY[0]|'oi'" "(SELECT array_agg(g) FROM generate_series(1,51) g)|'oi'" "ARRAY[3]|''" "ARRAY[3]|'   '" "ARRAY[3]|repeat('a',1001)" "NULL|'oi'" "ARRAY[3]|NULL"; do
  check "config: invalido ($(printf '%s' "${caso%%|*}" | cut -c1-24) / $(printf '%s' "${caso##*|}" | cut -c1-14)) -> VALIDACAO" "$(tok "$(as "$ADM" "SELECT hub_chat_app_config_salvar(${caso%%|*}, ${caso##*|});")")" "VALIDACAO"
done
check "config: nada gravado pelas invalidas" "$(own "SELECT cardinality(setor_ids)||'|'||coalesce(saudacao,'-') FROM \"ChatAppConfig\"")" "0|-"
check "config: salvar devolve antes/depois" "$(as "$ADM" "SELECT hub_chat_app_config_salvar(ARRAY[3,16], '  Ola, motorista  ');" | jq -c '[.antes.setorIds,.depois.setorIds,.depois.saudacao]')" '[[],[3,16],"Ola, motorista"]'
check "config: ler devolve o gravado com gravado_em e gravado_por" "$(as "$ADM" 'SELECT hub_chat_app_config();' | jq -c '[.setorIds,.saudacao,(.gravadoEm!=null)]')|$(own "SELECT gravado_por IS NOT NULL FROM \"ChatAppConfig\"")" '[[3,16],"Ola, motorista",true]|t'
check "config: 50 ids e 1000 chars passam (limites inclusivos)" "$(tok "$(as "$ADM" "SELECT hub_chat_app_config_salvar((SELECT array_agg(g) FROM generate_series(1,50) g), repeat('a',1000));")")" ""
check "RBAC: modulo chat_app existe, so admin_entidade tem a permissao, ModuloEntidade nao semeado pela migration" "$(own "SELECT (SELECT count(*) FROM \"Modulo\" WHERE codigo='chat_app')||'|'||(SELECT string_agg(p.nome,',') FROM \"PapelPermissao\" pp JOIN \"Papel\" p ON p.id=pp.papel_id JOIN \"Permissao\" pe ON pe.id=pp.permissao_id WHERE pe.codigo='chat_app.configurar')||'|'||(SELECT count(*) FROM \"ModuloEntidade\" me JOIN \"Modulo\" m ON m.id=me.modulo_id WHERE m.codigo='chat_app' AND me.empresa_id<>9101)")" "1|admin_entidade|0"
check "GRANT: EXECUTE so nas 8 funcoes do contrato; enfileirar e carga_inicial sem GRANT; PUBLIC sem nada" "$(own "SELECT count(*) FILTER (WHERE has_function_privilege('authenticated', p.oid, 'EXECUTE'))||'|'||count(*) FILTER (WHERE has_function_privilege('public', p.oid, 'EXECUTE')) FROM pg_proc p WHERE p.proname IN ('hub_cmv_contato_enfileirar','hub_cmv_contato_reivindicar','hub_cmv_contato_registrar','hub_cmv_contato_carga_inicial','hub_cmv_saude','hub_cmv_alerta_registrar','hub_cmv_expurgar','hub_cmv_webhook_registrar','hub_chat_app_config','hub_chat_app_config_salvar')")" "8|0"

echo "===================================================================="
echo "CHAT-MOTORISTA-DB${CHAT_NEG:+ (controle negativo: $CHAT_NEG)}: PASS=$passes FAIL=$fails"
if [ -n "${CHAT_NEG:-}" ]; then
  [ $fails -gt 0 ] && echo "controle negativo EFETIVO: o driver reprovou ($fails) sem a protecao" || echo "ATENCAO: controle negativo NAO reprovou nada — controle oco"
  exit 0
fi
echo "===================================================================="
exit $([ "$fails" -eq 0 ] && echo 0 || echo 1)
