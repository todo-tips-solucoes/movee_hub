#!/usr/bin/env bash
# =============================================================================
# hub-chat-contato-unico-db.sh — chat do motorista, migration 0144 (UMA conversa por conta): prova EM BANCO.
# Plano: docs/plans/chat-motorista/PLANO-CONTATO-UNICO.md. Stack EFEMERO (hub-test-*), todas as migrations, RPCs
# chamadas como o PostgREST (SET ROLE authenticated + claims). Nao toca producao.
#
# Cobre: migracao de dados (2+ linhas por conta -> 1 canonica, outras ARQUIVADAS, nunca apagadas; nao lidas somadas;
# reaplicar nao muda nada) · indice unico parcial por conta · abrir/trocar setor com reserva POR CONTA (corridas reais:
# 8 abas na conta nova; 2 trocas na conta pronta; equipe x motorista) · _fixado grava o setor efetivo e solta a reserva
# · nao lidas = {setor atual: n} · webhook por ticket so na linha ativa (arquivada cai no fallback por telefone) ·
# setor_por_ticket (claim do webhook) · GRANTs.
#
# A migracao de dados e provada reconstruindo o estado anterior (indice por conta removido, linhas por setor) e
# REAPLICANDO a 0144 com psql -1, como o migrate.sh faz.
#
# Controles negativos (guarda anti-oco ABORTA se a reversao nao aplicou):
#   CHAT_NEG=lock_conta    -> abrir sem a trava por conta (pausa entre o SELECT e o INSERT): 8 abas abrem 2+ reservas
#   CHAT_NEG=reserva_troca -> abrir de conversa pronta NAO reserva a troca de setor: 2 trocas simultaneas passam
#   CHAT_NEG=webhook_claim -> setor_por_ticket sem conferir a claim do webhook
# CHAT_REUSE=<projeto compose ja no ar e migrado> reaproveita o stack (so para desenvolver o driver).
# Uso: infra/hub/testes/hub-chat-contato-unico-db.sh
# =============================================================================
set -uo pipefail

HUB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${HUB_TEST_ENV:-/var/lib/hub_secrets/.env.hub.test}"
COMPOSE="$HUB_DIR/compose.hub.test.yml"
RUNID="$(date +%s)-$$"
PROJECT="${CHAT_REUSE:-hub-test-chatu-$RUNID}"
TMP="$(mktemp -d)"
M144="$HUB_DIR/migrations/0144_chat_contato_unico.sql"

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
  grep -q "0144_chat_contato_unico.sql" "$TMP/migrate.log" || { echo "FAIL: 0144 nao aplicada"; exit 1; }
fi

psql_t() { dc exec -T db psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"; }
psql_relaxed() { dc exec -T db psql -U "$DB_USER" -d "$DB_NAME" "$@"; }

fails=0; passes=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS: $1"; passes=$((passes + 1)); else echo "FAIL: $1 (obtido='$2' esperado='$3')"; fails=$((fails + 1)); fi
}
tok() { printf '%s' "$1" | grep -oE 'ERROR:  [A-Z_]+$|permission denied[^"]*|duplicate key' | head -1 | sed -e 's/^ERROR:  //' -e 's/^permission denied.*/permission denied/'; }
own() { psql_t -tAc "$1"; }
as() {
  psql_relaxed -tA 2>&1 <<SQL | grep -vE '^(BEGIN|COMMIT|ROLLBACK|SET)$' | grep -v '^$' | grep -vE '^(DETAIL|CONTEXT|HINT|LINE|QUERY)|^PL/pgSQL|^SQL (statement|function)'
BEGIN;
SELECT set_config('request.jwt.claims', '$1', true) \gset
SET ROLE authenticated;
$2
COMMIT;
SQL
}
WH='{"hub_cmv_webhook":true,"escopo":[]}'
wh() { as "$WH" "$1"; }

patch_fn() {
  psql_t -tA -c "SELECT pg_get_functiondef('$1'::regprocedure);" > "$TMP/fn.sql"
  cp "$TMP/fn.sql" "$TMP/fn.orig"
  sed -i "$2" "$TMP/fn.sql"
  cmp -s "$TMP/fn.orig" "$TMP/fn.sql" && { echo "ABORTA: patch_fn nao alterou $1 (controle negativo OCO)"; exit 1; }
  psql_t -q < "$TMP/fn.sql" >/dev/null
}
neg() {
  patch_fn "$1" "$2"
  own "SELECT pg_get_functiondef('$1'::regprocedure) ~ '$3'" | grep -q f || { echo "ABORTA: o padrao '$3' ainda esta no corpo vivo — controle OCO"; exit 1; }
  echo "NEG ${CHAT_NEG}: $1 sem '$3' (conferido no corpo vivo)"
}

# ============================ fixtures SINTETICAS ============================
psql_t -q <<'SQL' >"$TMP/seed.log" 2>&1 || { echo "FAIL: seed"; cat "$TMP/seed.log"; exit 1; }
INSERT INTO "EmpresaGrupoMovee" (id_empresa) VALUES (9201) ON CONFLICT DO NOTHING;
INSERT INTO "Usuario" (email, senha_hash, nome) VALUES ('opu@example.com','x','Op 9201');
INSERT INTO "UsuarioEntidade" (usuario_id, empresa_id, papel_id, ativo) VALUES
  ((SELECT id FROM "Usuario" WHERE email='opu@example.com'), 9201, (SELECT id FROM "Papel" WHERE nome='operador'), true);
INSERT INTO "ModuloEntidade" (modulo_id, empresa_id, ativo) SELECT m.id, 9201, true FROM "Modulo" m WHERE m.codigo = 'chat_app';
INSERT INTO "ContaMotorista" (cnpj_prestador, nome, telefone, ativo) VALUES
  ('92000000000001','Ana Unica','5541999991001', true),
  ('92000000000002','Bia Unica','5541999991002', true),
  ('92000000000003','Caio Unico','5541999991003', true),
  ('92000000000004','Duda Unica','5541999991004', true),
  ('92000000000005','Edu Unico','5541999991005', true);
INSERT INTO "Entregador" (id_empresa, id_externo, nome, motorista_id)
  SELECT 9201, gen_random_uuid(), cm.nome, cm.id FROM "ContaMotorista" cm WHERE cm.cnpj_prestador ~ '^92' ORDER BY cm.id;
UPDATE "ChatAppConfig" SET setor_ids = ARRAY[6,9,83] WHERE id = 1;
SQL
cid() { own "SELECT id FROM \"ContaMotorista\" WHERE cnpj_prestador='$1'"; }
A=92000000000001; B=92000000000002; C=92000000000003; D=92000000000004; E=92000000000005
AC=$(cid $A); BC=$(cid $B); CC=$(cid $C); DC=$(cid $D); EC=$(cid $E)
mot() { as "{\"motorista_cnpj\":\"$1\",\"escopo\":[]}" "$2"; }
OPU="{\"sub\":\"$(own "SELECT id FROM \"Usuario\" WHERE email='opu@example.com'")\",\"empresa_ativa\":\"9201\",\"escopo\":[9201]}"
H1='a1b2c3d4e5f60718293a4b5c6d7e8f91'; H2='b2c3d4e5f60718293a4b5c6d7e8f90a2'; H3='c3d4e5f60718293a4b5c6d7e8f90a1b3'
H4='d4e5f60718293a4b5c6d7e8f90a1b2c4'; H5='e5f60718293a4b5c6d7e8f90a1b2c3d5'; H6='f60718293a4b5c6d7e8f90a1b2c3d4e6'
ativa() { own "SELECT $1 FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$2 AND arquivada_em IS NULL"; }

# ============================ esquema ============================
check "esquema: UNIQUE(conta, setor) da 0138 saiu" "$(own "SELECT count(*) FROM pg_constraint WHERE conname='chatmotoristaconversa_conta_setor_uniq'")" "0"
check "esquema: indice unico parcial por conta (WHERE arquivada_em IS NULL)" "$(own "SELECT (indexdef ~ 'UNIQUE' AND indexdef ~ 'arquivada_em IS NULL')::text FROM pg_indexes WHERE indexname='ux_chatmotoristaconversa_conta_ativa'")" "true"
check "esquema: SchemaMigration tem 1 linha da 0144" "$(own "SELECT count(*) FROM \"SchemaMigration\" WHERE nome LIKE '0144%'")" "1"

# ============================ migracao de dados (estado anterior reconstruido) ============================
own "DROP INDEX ux_chatmotoristaconversa_conta_ativa" >/dev/null
psql_t -q <<SQL >"$TMP/seed-dados.log" 2>&1 || { echo "FAIL: seed de dados"; cat "$TMP/seed-dados.log"; exit 1; }
-- A: tres linhas (uma por setor). Canonica = a de evento mais recente (setor 9); a reserva sem canal nunca e canonica.
INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, canal_c, canal_h, ticket_id, setor_fixado, nao_lidas, ultimo_evento_em)
VALUES ($AC, 6, '8', '$H1', 5001, true, 2, now() - interval '2 hours'),
       ($AC, 9, '8', '$H2', 5002, true, 3, now() - interval '1 hour');
INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, reservado_ate) VALUES ($AC, 83, now() + interval '30 seconds');
-- B: duas linhas sem evento: empate -> maior id
INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, canal_c, canal_h, ticket_id, setor_fixado, nao_lidas)
VALUES ($BC, 6, '8', '$H3', 5003, true, 1);
INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, canal_c, canal_h, ticket_id, setor_fixado, nao_lidas)
VALUES ($BC, 9, '8', '$H4', 5004, true, 1);
-- C: uma linha so (nada muda)
INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, canal_c, canal_h, ticket_id, setor_fixado, nao_lidas)
VALUES ($CC, 83, '8', '$H5', 5005, true, 4);
SQL
TOTAL0="$(own 'SELECT count(*) FROM "ChatMotoristaConversa"')"
psql_t -q -1 -f - < "$M144" >"$TMP/m144.log" 2>&1
check "migracao: 0144 reaplicada com psql -1 sobre linhas por setor, sem erro" "$(grep -c ERROR "$TMP/m144.log")" "0"
check "migracao: NENHUMA linha apagada" "$(own 'SELECT count(*) FROM "ChatMotoristaConversa"')" "$TOTAL0"
check "migracao: A -> canonica = evento mais recente (setor 9, ticket 5002), nao lidas somadas (2+3)" "$(ativa "setor_id||'|'||ticket_id||'|'||nao_lidas" $AC)" "9|5002|5"
check "migracao: A -> as outras 2 (inclusive a reserva sem canal) arquivadas, zeradas e sem reserva" "$(own "SELECT count(*)||'|'||sum(nao_lidas)||'|'||count(reservado_ate) FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$AC AND arquivada_em IS NOT NULL")" "2|0|0"
check "migracao: B -> empate de evento, fica a de maior id (ticket 5004), nao lidas 1+1" "$(ativa "ticket_id||'|'||nao_lidas" $BC)" "5004|2"
check "migracao: C -> linha unica intacta, nao arquivada" "$(own "SELECT setor_id||'|'||nao_lidas||'|'||(arquivada_em IS NULL)::text FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$CC")" "83|4|true"
check "migracao: indice por conta recriado" "$(own "SELECT count(*) FROM pg_indexes WHERE indexname='ux_chatmotoristaconversa_conta_ativa'")" "1"
ARQ1="$(own 'SELECT string_agg(id||arquivada_em::text, ",") FROM "ChatMotoristaConversa" WHERE arquivada_em IS NOT NULL')"
psql_t -q -1 -f - < "$M144" >"$TMP/m144b.log" 2>&1
check "migracao: reaplicar de novo nao muda nada (mesmas arquivadas, mesmo carimbo)" "$(grep -c ERROR "$TMP/m144b.log")|$(own 'SELECT string_agg(id||arquivada_em::text, ",") FROM "ChatMotoristaConversa" WHERE arquivada_em IS NOT NULL')" "0|$ARQ1"
check "indice: 2a linha ATIVA da mesma conta -> duplicate key" "$(tok "$(own "INSERT INTO \"ChatMotoristaConversa\" (conta_motorista_id, setor_id) VALUES ($AC, 6)" 2>&1)")" "duplicate key"
check "indice: linha ARQUIVADA da mesma conta e aceita" "$(own "WITH x AS (INSERT INTO \"ChatMotoristaConversa\" (conta_motorista_id, setor_id, arquivada_em) VALUES ($AC, 6, now()) RETURNING 1) SELECT count(*) FROM x")" "1"

# controles negativos: depois das reaplicacoes (que restaurariam o corpo)
case "${CHAT_NEG:-}" in
  lock_conta)    neg 'hub_chat_conversa_abrir_conta(integer,integer,boolean)' 's/^\( *\)PERFORM pg_advisory_xact_lock.*/\1NULL;/;/SELECT \* INTO r FROM "ChatMotoristaConversa"/a\    PERFORM pg_sleep(3);' 'pg_advisory_xact_lock';;
  reserva_troca) neg 'hub_chat_conversa_abrir_conta(integer,integer,boolean)' "s/THEN now() + interval '45 seconds' END/THEN NULL::timestamptz END/" 'THEN now';;
  webhook_claim) neg 'hub_chat_conversa_setor_por_ticket(bigint,integer)' '/G-SETOR-WEBHOOK-CLAIM/s/IF NOT hub_jwt_cmv_webhook()/IF false/' 'IF NOT hub_jwt_cmv_webhook';;
esac

# ============================ abrir / trocar setor (conta A, canonica no setor 9) ============================
check "abrir no setor atual -> pronta, canal da canonica, setorAtualId 9, nada pendente" "$(mot $A 'SELECT hub_chat_conversa_abrir(9);' | jq -c '[.estado,.h,.setorAtualId,.ticketId,.fixar]')" "[\"pronta\",\"$H2\",9,5002,false]"
check "abrir no setor atual NAO reserva a conta e zera as nao lidas (app)" "$(ativa "(reservado_ate IS NULL)::text||'|'||nao_lidas" $AC)" "true|0"
check "trocar para setor fora da config -> SETOR_NAO_PERMITIDO" "$(tok "$(mot $A 'SELECT hub_chat_conversa_abrir(77);')")" "SETOR_NAO_PERMITIDO"
check "trocar (6): pronta com o MESMO canal e setorAtualId ainda 9; conta reservada" "$(mot $A 'SELECT hub_chat_conversa_abrir(6);' | jq -c '[.estado,.h,.setorAtualId]')|$(ativa "(reservado_ate > now())::text" $AC)" "[\"pronta\",\"$H2\",9]|true"
check "durante a troca, outro abrir da conta (qualquer setor) -> ocupada" "$(mot $A 'SELECT hub_chat_conversa_abrir(6);' | jq -r .estado)|$(mot $A 'SELECT hub_chat_conversa_abrir(9);' | jq -r .estado)" "ocupada|ocupada"
check "equipe na mesma conta durante a troca -> ocupada" "$(as "$OPU" "SELECT hub_chat_equipe_conversa_abrir($AC, 83);" | jq -r .estado)" "ocupada"
mot $A 'SELECT hub_chat_conversa_fixado(6, 5002);' >/dev/null
check "_fixado grava o setor EFETIVO (6) e solta a reserva" "$(ativa "setor_id||'|'||ticket_id||'|'||(reservado_ate IS NULL)::text||'|'||setor_fixado::text" $AC)" "6|5002|true|true"
check "depois da troca: abrir(6) e o setor atual -> pronta sem reservar" "$(mot $A 'SELECT hub_chat_conversa_abrir(6);' | jq -c '[.estado,.setorAtualId]')|$(ativa "(reservado_ate IS NULL)::text" $AC)" "[\"pronta\",6]|true"
mot $A 'SELECT hub_chat_conversa_abrir(83);' >/dev/null
mot $A 'SELECT hub_chat_conversa_liberar(83);' >/dev/null
check "_liberar numa conversa pronta so solta a reserva (linha e setor ficam)" "$(ativa "setor_id||'|'||(reservado_ate IS NULL)::text||'|'||canal_h" $AC)" "6|true|$H2"
check "recusa: _fixado com o setor REAL do CMV (83) grava 83" "$(mot $A 'SELECT hub_chat_conversa_abrir(9);' >/dev/null; mot $A 'SELECT hub_chat_conversa_fixado(83, 5002);' >/dev/null; ativa setor_id $AC)" "83"
check "_fixado com setor invalido -> SETOR_NAO_PERMITIDO" "$(tok "$(mot $A 'SELECT hub_chat_conversa_fixado(0, 5002);')")" "SETOR_NAO_PERMITIDO"
check "setor retirado da config: abrir no setor ATUAL segue (83 fora da config)" "$(own 'UPDATE "ChatAppConfig" SET setor_ids = ARRAY[6,9] WHERE id = 1' >/dev/null; mot $A 'SELECT hub_chat_conversa_abrir(83);' | jq -r .estado)" "pronta"
own 'UPDATE "ChatAppConfig" SET setor_ids = ARRAY[6,9,83] WHERE id = 1' >/dev/null

# --- nao lidas: {setor atual: n} da canonica (arquivadas nunca aparecem) ---
own "UPDATE \"ChatMotoristaConversa\" SET nao_lidas = 7 WHERE conta_motorista_id=$AC" >/dev/null
check "setores: naoLidas so do setor atual da canonica" "$(mot $A 'SELECT hub_chat_motorista_setores();' | jq -c .naoLidas)" '{"83":7}'

# ============================ corridas reais ============================
# 8 abas, conta SEM conversa (D): exatamente 1 reservada
for i in 1 2 3 4 5 6 7 8; do ( mot $D 'SELECT hub_chat_conversa_abrir(9);' | jq -r .estado > "$TMP/c8.$i" ) & done
wait
check "corrida: 8 abas na conta nova -> 1 reservada e 7 ocupadas" "$(cat "$TMP"/c8.* | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')" "ocupada=7 reservada=1 "
check "corrida: 1 linha ativa so para D" "$(own "SELECT count(*) FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$DC AND arquivada_em IS NULL")" "1"
# equipe x motorista na conta nova E, setores DIFERENTES: uma entrada so
( as "$OPU" "SELECT hub_chat_equipe_conversa_abrir($EC, 6);" | jq -r .estado > "$TMP/eq.1" ) &
( mot $E 'SELECT hub_chat_conversa_abrir(9);' | jq -r .estado > "$TMP/eq.2" ) &
wait
check "corrida: equipe x motorista em setores diferentes na conta nova -> 1 reservada + 1 ocupada" "$(cat "$TMP"/eq.* | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')" "ocupada=1 reservada=1 "
# duas trocas simultaneas na conta PRONTA (A, setor atual 83): so uma fica com a reserva
own "UPDATE \"ChatMotoristaConversa\" SET reservado_ate = NULL WHERE conta_motorista_id=$AC" >/dev/null
( mot $A 'SELECT hub_chat_conversa_abrir(6);' | jq -r .estado > "$TMP/tr.1" ) &
( as "$OPU" "SELECT hub_chat_equipe_conversa_abrir($AC, 9);" | jq -r .estado > "$TMP/tr.2" ) &
wait
check "corrida: 2 trocas simultaneas na conta pronta (app x equipe) -> 1 pronta + 1 ocupada" "$(cat "$TMP"/tr.* | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')" "ocupada=1 pronta=1 "

# --- registrar fecha a reserva da CONTA (D) ---
own "UPDATE \"ChatMotoristaConversa\" SET reservado_ate = now() - interval '1 second' WHERE conta_motorista_id=$DC" >/dev/null
check "reserva expirada retomada para OUTRO setor -> reservada e o setor da reserva passa a ser o novo" "$(mot $D 'SELECT hub_chat_conversa_abrir(6);' | jq -r .estado)|$(ativa setor_id $DC)" "reservada|6"
mot $D "SELECT hub_chat_conversa_registrar(6, '8', '$H6', NULL);" >/dev/null
check "registrar grava o canal na linha da conta; 2o registrar -> RESERVA_PERDIDA" "$(ativa "canal_h||'|'||setor_fixado::text" $DC)|$(tok "$(mot $D "SELECT hub_chat_conversa_registrar(9, '8', '$H6', NULL);")")" "$H6|false|RESERVA_PERDIDA"
check "pronta ainda nao fixada -> fixar=true e reserva a conta (troca pendente)" "$(mot $D 'SELECT hub_chat_conversa_abrir(6);' | jq -c '[.estado,.fixar]')|$(ativa "(reservado_ate > now())::text" $DC)" '["pronta",true]|true'
mot $D 'SELECT hub_chat_conversa_fixado(6, 5006);' >/dev/null
check "descartar com h alheio nao apaga; com o h certo apaga so a linha ativa daquele canal" "$(mot $D "SELECT hub_chat_conversa_descartar(6, '$H2');" >/dev/null; ativa 'count(*)' $DC)|$(mot $D "SELECT hub_chat_conversa_descartar(6, '$H6');" >/dev/null; own "SELECT count(*) FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$DC")" "1|0"

# ============================ webhook ============================
check "por_ticket: ticket da canonica -> setor atual; ticket ARQUIVADO -> null" "$(wh 'SELECT hub_chat_conversa_por_ticket(5002);' | jq -c .setorId)|$(wh 'SELECT hub_chat_conversa_por_ticket(5001);')" "$(ativa setor_id $AC)|"
check "setor_por_ticket: sem claim do webhook -> PERMISSAO_NEGADA (motorista e equipe)" "$(tok "$(mot $A 'SELECT hub_chat_conversa_setor_por_ticket(5002, 9);')")|$(tok "$(as "$OPU" 'SELECT hub_chat_conversa_setor_por_ticket(5002, 9);')")" "PERMISSAO_NEGADA|PERMISSAO_NEGADA"
check "setor_por_ticket: transferencia no painel grava o setor atual; repetida -> false" "$(wh 'SELECT hub_chat_conversa_setor_por_ticket(5002, 9);')|$(ativa setor_id $AC)|$(wh 'SELECT hub_chat_conversa_setor_por_ticket(5002, 9);')" "t|9|f"
check "setor_por_ticket: ticket arquivado nao muda nada; setor invalido -> VALIDACAO" "$(wh 'SELECT hub_chat_conversa_setor_por_ticket(5001, 83);')|$(own "SELECT setor_id FROM \"ChatMotoristaConversa\" WHERE ticket_id=5001")|$(tok "$(wh 'SELECT hub_chat_conversa_setor_por_ticket(5002, 0);')")" "f|6|VALIDACAO"
own "UPDATE \"ChatMotoristaConversa\" SET nao_lidas = 0, ultimo_push_em = NULL WHERE conta_motorista_id=$AC" >/dev/null
last_n() { own "SELECT titulo||'|'||link FROM \"NotificacaoMotorista\" WHERE cnpj_prestador='$A' ORDER BY id DESC LIMIT 1"; }
check "push por ticket da canonica: link do setor ATUAL e nao lida na canonica" "$(wh "SELECT hub_cmv_webhook_registrar('evu-1', ARRAY[]::text[], true, 5002, '{\"9\":\"Operacional\"}'::jsonb);")|$(last_n)|$(ativa nao_lidas $AC)" "push|Operacional respondeu|/chat?setor=9|1"
check "push por ticket ARQUIVADO: fallback por telefone (link generico); arquivada nao conta nao lida" "$(wh "SELECT hub_cmv_webhook_registrar('evu-2', ARRAY['5541999991001'], true, 5001, NULL);")|$(last_n)|$(own "SELECT nao_lidas FROM \"ChatMotoristaConversa\" WHERE ticket_id=5001")" "push|Nova resposta no chat|/chat|0"
check "push por ticket arquivado sem telefone -> sem_vinculo" "$(wh "SELECT hub_cmv_webhook_registrar('evu-3', ARRAY[]::text[], true, 5003, NULL);")" "sem_vinculo"

# ============================ GRANTs ============================
check "GRANT: setor_por_ticket com EXECUTE a authenticated, PUBLIC sem" "$(own "SELECT has_function_privilege('authenticated', 'hub_chat_conversa_setor_por_ticket(bigint,integer)', 'EXECUTE')::text||'|'||has_function_privilege('public', 'hub_chat_conversa_setor_por_ticket(bigint,integer)', 'EXECUTE')::text")" "true|false"
check "GRANT: RPCs recriadas mantem EXECUTE (app 8 + equipe 7 + webhook 2)" "$(own "SELECT count(*) FILTER (WHERE has_function_privilege('authenticated', p.oid, 'EXECUTE'))||'|'||count(*) FILTER (WHERE has_function_privilege('public', p.oid, 'EXECUTE')) FROM pg_proc p WHERE p.proname IN ('hub_chat_motorista_setores','hub_chat_conversa_abrir','hub_chat_conversa_registrar','hub_chat_conversa_fixado','hub_chat_conversa_liberar','hub_chat_conversa_marcar','hub_chat_conversa_descartar','hub_chat_conversa_por_ticket','hub_chat_equipe_setores','hub_chat_equipe_conversa_abrir','hub_chat_equipe_conversa_registrar','hub_chat_equipe_conversa_fixado','hub_chat_equipe_conversa_liberar','hub_chat_equipe_conversa_marcar','hub_chat_equipe_conversa_descartar','hub_cmv_webhook_registrar','hub_chat_conversa_setor_por_ticket')")" "17|0"
check "GRANT: miolo interno (_conta) segue sem EXECUTE para authenticated/PUBLIC" "$(own "SELECT count(*) FILTER (WHERE has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('public', p.oid, 'EXECUTE'))||'|'||count(*) FROM pg_proc p WHERE p.proname IN ('hub_chat_conversa_abrir_conta','hub_chat_conversa_registrar_conta','hub_chat_conversa_fixado_conta','hub_chat_conversa_liberar_conta','hub_chat_conversa_marcar_conta','hub_chat_conversa_descartar_conta')")" "0|6"
check "RLS: tabela segue fechada para authenticated" "$(tok "$(mot $A 'SELECT canal_h FROM "ChatMotoristaConversa";')")" "permission denied"

echo "===================================================================="
echo "CHAT-CONTATO-UNICO-DB${CHAT_NEG:+ (controle negativo: $CHAT_NEG)}: PASS=$passes FAIL=$fails"
if [ -n "${CHAT_NEG:-}" ]; then
  [ $fails -gt 0 ] && echo "controle negativo EFETIVO: o driver reprovou ($fails) sem a protecao" || echo "ATENCAO: controle negativo NAO reprovou nada — controle oco"
  exit 0
fi
echo "===================================================================="
exit $([ "$fails" -eq 0 ] && echo 0 || echo 1)
