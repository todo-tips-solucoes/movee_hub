#!/usr/bin/env bash
# =============================================================================
# hub-chat-motorista-db.sh — feature chat-motorista, FASE 2: prova EM BANCO da 0136.
# Stack EFEMERO (hub-test-*), aplica TODAS as migrations e exercita as RPCs como o PostgREST as chamaria
# (SET ROLE authenticated + claims). Stub nao ve gatilho: tudo aqui e Postgres de verdade. Nao toca producao.
#
# 0138 (conversa por setor): ver o bloco "0138" no fim — unique, lock (corrida real, 8 sessoes), elegibilidade, RLS sem
# grant, hash so ao dono, webhook por chamadoId (nao lidas, cooldown por conversa, fallback por telefone), allowlist do link.
# Cobre: idempotencia da 0136 · fila de contatos (gatilhos, carga, reivindicar, lease, registrar, backoff, erro) ·
# CPF so com a claim do worker · webhook (claim, dedupe, push, cooldown, ambiguo, sem vinculo) · config de setores.
#
# Controles negativos (so em stack de teste; guarda anti-oco ABORTA se a reversao nao aplicou):
#   CHAT_NEG=claim_cpf     -> G-CPF-CLAIM: reivindicar sem a checagem da claim
#   CHAT_NEG=claim_webhook -> G-WEBHOOK-CLAIM: webhook_registrar sem a checagem da claim
#   CHAT_NEG=idemp         -> G-IDEMP-WEBHOOK: dedupe do eventoId removido (sempre "inseriu")
#   CHAT_NEG=grupo         -> G-GRUPO: reivindicar sem o filtro de grupo Movee
#   (0138)
#   CHAT_NEG=setor         -> abrir conversa sem conferir o setor contra a config (SETOR_NAO_PERMITIDO)
#   CHAT_NEG=elegivel      -> elegibilidade sem o grupo Movee
#   CHAT_NEG=setor_retirado -> abrir exige o setor na config MESMO com conversa ja existente (regressao do item 3)
#   CHAT_NEG=fixado        -> _fixado nao grava setor_fixado (a fixacao pendente nunca fecha: re-fixa para sempre)
#   CHAT_NEG=lock          -> abrir sem o advisory lock (janela de 0,5 s): 2 abas abrem 2 conversas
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
  grep -q "0138_chat_motorista_conversa_por_setor.sql" "$TMP/migrate.log" || { echo "FAIL: 0138 nao aplicada"; exit 1; }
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
# a serie e reaplicada EM ORDEM (a 0138 troca a assinatura do webhook e o CHECK do link recriados pela 0136)
psql_t -q -f - < "$HUB_DIR/migrations/0136_chat_motorista.sql" >"$TMP/reapply.log" 2>&1
psql_t -q -f - < "$HUB_DIR/migrations/0138_chat_motorista_conversa_por_setor.sql" >>"$TMP/reapply.log" 2>&1
check "idempotencia: 0136 e 0138 aplicadas de novo, em ordem, sem erro" "$(grep -c 'ERROR' "$TMP/reapply.log")" "0"
check "idempotencia: SchemaMigration tem 1 linha da 0138" "$(own "SELECT count(*) FROM \"SchemaMigration\" WHERE nome LIKE '0138%'")" "1"
check "0138: so UMA assinatura de hub_cmv_webhook_registrar (a de 3 argumentos saiu)" "$(own "SELECT count(*) FROM pg_proc WHERE proname='hub_cmv_webhook_registrar'")" "1"
check "idempotencia: SchemaMigration tem 1 linha da 0136" "$(own "SELECT count(*) FROM \"SchemaMigration\" WHERE nome LIKE '0136%'")" "1"
check "seed: ChatAppConfig e CmvSyncControle com 1 linha" "$(own "SELECT (SELECT count(*) FROM \"ChatAppConfig\")||'|'||(SELECT count(*) FROM \"CmvSyncControle\")")" "1|1"

# controles negativos entram DEPOIS da reaplicacao da 0136 (que restauraria o corpo original)
case "${CHAT_NEG:-}" in
  claim_cpf)     neg 'hub_cmv_contato_reivindicar(uuid,integer)' '/G-CPF-CLAIM/s/IF NOT hub_jwt_cmv_sync_worker()/IF false/' 'IF NOT hub_jwt_cmv_sync_worker';;
  claim_webhook) neg 'hub_cmv_webhook_registrar(text,text[],boolean,bigint,jsonb)' '/G-WEBHOOK-CLAIM/s/IF NOT hub_jwt_cmv_webhook()/IF false/' 'IF NOT hub_jwt_cmv_webhook';;
  idemp)         neg 'hub_cmv_webhook_registrar(text,text[],boolean,bigint,jsonb)' '/G-IDEMP-WEBHOOK/s/ON CONFLICT DO NOTHING/ON CONFLICT (evento_id) DO UPDATE SET recebido_em = now()/' 'ON CONFLICT DO NOTHING; -- guarda:G-IDEMP';;
  grupo)         neg 'hub_cmv_contato_reivindicar(uuid,integer)' '/G-GRUPO/s/IF NOT hub_cnpj_do_grupo_movee(r.cnpj_prestador)/IF false/' 'IF NOT hub_cnpj_do_grupo_movee';;
  setor)         neg 'hub_chat_conversa_abrir(integer)' 's/NOT EXISTS (SELECT 1 FROM "ChatAppConfig" c WHERE c.id = 1 AND p_setor_id = ANY (c.setor_ids))/false/' 'p_setor_id = ANY';;
  setor_retirado) neg 'hub_chat_conversa_abrir(integer)' 's/p_setor_id <= 0 THEN/p_setor_id <= 0 OR NOT EXISTS (SELECT 1 FROM "ChatAppConfig" c WHERE c.id = 1 AND p_setor_id = ANY (c.setor_ids)) THEN/' 'p_setor_id <= 0 THEN';;
  fixado)        neg 'hub_chat_conversa_fixado(integer,bigint)' 's/setor_fixado = true/setor_fixado = false/' 'setor_fixado = true';;
  elegivel)      neg 'hub_chat_motorista_conta_elegivel()' 's/AND hub_cnpj_do_grupo_movee(cm.cnpj_prestador)/AND true/' 'hub_cnpj_do_grupo_movee';;
  lock)          neg 'hub_chat_conversa_abrir(integer)' 's/^\( *\)PERFORM pg_advisory_xact_lock.*/\1PERFORM pg_sleep(0.5);/' 'pg_advisory_xact_lock';;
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

# ============================ 0138: conversa por setor ============================
MOTC='{"motorista_cnpj":"91000000000003","escopo":[]}'   # C: empresa 9102, fora do grupo Movee
MOTE='{"motorista_cnpj":"91000000000005","escopo":[]}'   # E: conta inativa
MOTF='{"motorista_cnpj":"91000000000006","escopo":[]}'   # F: elegivel (9101)
H1='a1b2c3d4e5f60718293a4b5c6d7e8f90'; H2='b2c3d4e5f60718293a4b5c6d7e8f90a1'
mot() { as "$MOT" "$1"; }
conv() { own "SELECT $1 FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$(cid $2) AND setor_id=$3"; }
own "UPDATE \"ChatAppConfig\" SET setor_ids = ARRAY[6,9] WHERE id = 1" >/dev/null
own "DELETE FROM \"ChatMotoristaConversa\"" >/dev/null
ENT_A="$(own "SELECT id FROM \"Entregador\" WHERE motorista_id=$(cid $A)")"
as "$CARGA" "SELECT hub_entregador_documento_gravar($ENT_A, '52998224725', 'CARGA_INICIAL');" >/dev/null

# --- elegibilidade (unica) ---
# a empresa de C (9102) TEM o modulo ligado: so o filtro de grupo Movee pode barrar C (senao o controle negativo fica oco)
own "INSERT INTO \"ModuloEntidade\" (modulo_id, empresa_id, ativo) SELECT m.id, 9102, true FROM \"Modulo\" m WHERE m.codigo = 'chat_app' ON CONFLICT DO NOTHING" >/dev/null
check "elegivel: sem claim -> CHAT_INDISPONIVEL" "$(tok "$(as '{"escopo":[]}' 'SELECT hub_chat_motorista_setores();')")" "CHAT_INDISPONIVEL"
check "elegivel: conta fora do grupo Movee (C), mesmo com o modulo ligado na empresa -> CHAT_INDISPONIVEL" "$(tok "$(as "$MOTC" 'SELECT hub_chat_motorista_setores();')")" "CHAT_INDISPONIVEL"
check "elegivel: conta inativa (E) -> CHAT_INDISPONIVEL" "$(tok "$(as "$MOTE" 'SELECT hub_chat_motorista_setores();')")" "CHAT_INDISPONIVEL"
check "elegivel: claim com CNPJ de 13 digitos (formato invalido) -> CHAT_INDISPONIVEL" "$(tok "$(as '{"motorista_cnpj":"9100000000000","escopo":[]}' 'SELECT hub_chat_motorista_setores();')")" "CHAT_INDISPONIVEL"
check "elegivel: claim de webhook/worker NAO vale como motorista" "$(tok "$(wh 'SELECT hub_chat_motorista_setores();')")|$(tok "$(wk "SELECT hub_chat_conversa_abrir(6);")")" "CHAT_INDISPONIVEL|CHAT_INDISPONIVEL"
own "UPDATE \"ModuloEntidade\" SET ativo=false WHERE empresa_id=9101 AND modulo_id=(SELECT id FROM \"Modulo\" WHERE codigo='chat_app')" >/dev/null
check "elegivel: modulo chat_app desligado na empresa -> CHAT_INDISPONIVEL" "$(tok "$(mot 'SELECT hub_chat_motorista_setores();')")" "CHAT_INDISPONIVEL"
own "UPDATE \"ModuloEntidade\" SET ativo=true WHERE empresa_id=9101 AND modulo_id=(SELECT id FROM \"Modulo\" WHERE codigo='chat_app')" >/dev/null
check "setores: A elegivel recebe os setores configurados e nenhuma nao lida" "$(mot 'SELECT hub_chat_motorista_setores();' | jq -c '[.setorIds,.naoLidas]')" '[[6,9],{}]'

# --- abrir / reservar / registrar ---
check "abrir: setor fora da config -> SETOR_NAO_PERMITIDO (e nada gravado)" "$(tok "$(mot 'SELECT hub_chat_conversa_abrir(77);')")|$(own 'SELECT count(*) FROM "ChatMotoristaConversa"')" "SETOR_NAO_PERMITIDO|0"
check "abrir: setor NULL -> SETOR_NAO_PERMITIDO" "$(tok "$(mot 'SELECT hub_chat_conversa_abrir(NULL);')")" "SETOR_NAO_PERMITIDO"
R1="$(mot 'SELECT hub_chat_conversa_abrir(6);')"
check "abrir: 1a vez -> reservada, com nome, telefone e CPF DA PROPRIA conta (para abrir no CMV)" "$(printf '%s' "$R1" | jq -c '[.estado,.nome,.telefone,.cpf]')" '["reservada","Ana Teste Nova","5541999990011","52998224725"]'
check "abrir: 2a vez durante a reserva -> ocupada (sem 2a abertura)" "$(mot 'SELECT hub_chat_conversa_abrir(6);' | jq -r .estado)" "ocupada"
check "abrir: outro setor da mesma conta e independente -> reservada" "$(mot 'SELECT hub_chat_conversa_abrir(9);' | jq -r .estado)" "reservada"
own "UPDATE \"ChatMotoristaConversa\" SET reservado_ate = now() - interval '1 second' WHERE setor_id=9" >/dev/null
check "abrir: reserva EXPIRADA e retomada por nova requisicao -> reservada" "$(mot 'SELECT hub_chat_conversa_abrir(9);' | jq -r .estado)" "reservada"
check "registrar: h fora do formato -> CHECK" "$(tok "$(mot "SELECT hub_chat_conversa_registrar(6, '8', 'curto', 175887);")")" 'violates check constraint "chatmotoristaconversa_canal_h_chk"'
check "registrar: sem reserva do setor -> RESERVA_PERDIDA" "$(tok "$(mot "SELECT hub_chat_conversa_registrar(7, '8', '$H1', 1);")")" "RESERVA_PERDIDA"
mot "SELECT hub_chat_conversa_registrar(6, '8', '$H1', 175887);" >/dev/null
check "registrar: grava canal e ticket e fecha a reserva" "$(conv "canal_h||'|'||ticket_id||'|'||(reservado_ate IS NULL)::text" $A 6)" "$H1|175887|true"
check "registrar: de novo (reserva ja fechada) -> RESERVA_PERDIDA" "$(tok "$(mot "SELECT hub_chat_conversa_registrar(6, '8', '$H2', 175899);")")" "RESERVA_PERDIDA"
check "registrar: mesmo ticket em OUTRO setor -> indice unico (duplicate key)" "$(mot "SELECT hub_chat_conversa_registrar(9, '8', '$H2', 175887);" | grep -c 'duplicate key')" "1"
check "abrir: conversa pronta devolve c e h, sem tocar no CMV" "$(mot 'SELECT hub_chat_conversa_abrir(6);' | jq -c '[.estado,.c,.h]')" "[\"pronta\",\"8\",\"$H1\"]"
mot "SELECT hub_chat_conversa_liberar(9);" >/dev/null
check "liberar: apaga so a reserva pendente (a pronta do setor 6 fica)" "$(own "SELECT count(*) FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$(cid $A)")" "1"
mot "SELECT hub_chat_conversa_liberar(6);" >/dev/null
check "liberar: NAO apaga conversa pronta" "$(conv 'canal_h' $A 6)" "$H1"
check "UNIQUE(conta, setor): INSERT duplicado direto -> duplicate key" "$(own "INSERT INTO \"ChatMotoristaConversa\" (conta_motorista_id, setor_id) VALUES ($(cid $A), 6)" 2>&1 | grep -c 'duplicate key')" "1"
check "CHECK: conversa pela metade (c sem h) recusada" "$(own "INSERT INTO \"ChatMotoristaConversa\" (conta_motorista_id, setor_id, canal_c) VALUES ($(cid $A), 11, '8')" 2>&1 | grep -c 'chatmotoristaconversa_pronta_chk')" "1"
check "CHECK: ticket sem canal recusado" "$(own "INSERT INTO \"ChatMotoristaConversa\" (conta_motorista_id, setor_id, ticket_id) VALUES ($(cid $A), 11, 999)" 2>&1 | grep -c 'chatmotoristaconversa_pronta_chk')" "1"

# --- fixacao pendente (item 2): canal gravado SEM ticket; abrir devolve fixar=true ate _fixado ---
check "abrir pronta ainda nao fixada -> fixar=true" "$(mot 'SELECT hub_chat_conversa_abrir(6);' | jq -c .fixar)" "true"
check "fixado: sem canal no setor -> RESERVA_PERDIDA" "$(tok "$(mot 'SELECT hub_chat_conversa_fixado(7, 1);')")" "RESERVA_PERDIDA"
mot "SELECT hub_chat_conversa_fixado(6, 175887);" >/dev/null
check "fixado: grava setor_fixado e o abrir seguinte devolve fixar=false" "$(conv 'setor_fixado::text' $A 6)|$(mot 'SELECT hub_chat_conversa_abrir(6);' | jq -c .fixar)" "true|false"
mot "SELECT hub_chat_conversa_abrir(9);" >/dev/null
mot "SELECT hub_chat_conversa_registrar(9, '8', '$H2', NULL);" >/dev/null
check "registrar sem ticket: canal gravado (nao se perde), ticket NULL, fixar=true no abrir" "$(conv "canal_h||'|'||(ticket_id IS NULL)::text" $A 9)|$(mot 'SELECT hub_chat_conversa_abrir(9);' | jq -c '[.estado,.fixar]')" "$H2|true|[\"pronta\",true]"
own "DELETE FROM \"ChatMotoristaConversa\" WHERE conta_motorista_id=$(cid $A) AND setor_id=9" >/dev/null

# --- setor retirado da config (item 3): so a CRIACAO exige setor configurado ---
own "UPDATE \"ChatAppConfig\" SET setor_ids = ARRAY[9] WHERE id = 1" >/dev/null
check "setor retirado: conversa JA existente (6) segue abrindo" "$(mot 'SELECT hub_chat_conversa_abrir(6);' | jq -r .estado)" "pronta"
check "setor retirado: setor sem conversa -> SETOR_NAO_PERMITIDO (criacao exige config)" "$(tok "$(mot 'SELECT hub_chat_conversa_abrir(7);')")" "SETOR_NAO_PERMITIDO"
check "setor retirado: setores lista so os configurados" "$(mot 'SELECT hub_chat_motorista_setores();' | jq -c .setorIds)" "[9]"
own "UPDATE \"ChatAppConfig\" SET setor_ids = ARRAY[6,9] WHERE id = 1" >/dev/null

# --- corrida real: 8 sessoes simultaneas pedem a MESMA conversa nova (F x setor 9) ---
for i in 1 2 3 4 5 6 7 8; do ( as "$MOTF" 'SELECT hub_chat_conversa_abrir(9);' | jq -r .estado > "$TMP/corrida.$i" ) & done
wait
check "lock: 8 abas simultaneas -> exatamente 1 reservada e 7 ocupadas (uma conversa so)" "$(cat "$TMP"/corrida.* | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')" "ocupada=7 reservada=1 "
check "lock: so 1 linha para (F, 9)" "$(conv 'count(*)' $F 9)" "1"

# --- RLS / grants / hash ---
check "RLS: SELECT direto em ChatMotoristaConversa como authenticated -> negado" "$(tok "$(as "$ADM" 'SELECT canal_h FROM "ChatMotoristaConversa";')")" "permission denied"
check "RLS: INSERT/UPDATE/DELETE direto como authenticated -> negado" "$(tok "$(mot 'DELETE FROM "ChatMotoristaConversa";')")|$(tok "$(mot "UPDATE \"ChatMotoristaConversa\" SET nao_lidas=0;")")|$(tok "$(mot "INSERT INTO \"ChatMotoristaConversa\" (conta_motorista_id, setor_id) VALUES (1, 1);")")" "permission denied|permission denied|permission denied"
check "RLS: tabela com RLS ligada e nenhuma policy" "$(own "SELECT relrowsecurity::text||'|'||(SELECT count(*) FROM pg_policy WHERE polrelid='\"ChatMotoristaConversa\"'::regclass) FROM pg_class WHERE oid='\"ChatMotoristaConversa\"'::regclass")" "true|0"
check "hash: nenhuma VIEW referencia a tabela" "$(own "SELECT count(*) FROM information_schema.view_table_usage WHERE table_name='ChatMotoristaConversa'")" "0"
check "hash: setores/webhook/por_ticket nunca devolvem canal_h" "$(mot 'SELECT hub_chat_motorista_setores();' | grep -c "$H1")|$(wh "SELECT hub_chat_conversa_por_ticket(175887);" | grep -c "$H1")" "0|0"
check "GRANT: 6 RPCs novas + webhook com EXECUTE a authenticated; elegivel interna sem; PUBLIC sem nada" "$(own "SELECT count(*) FILTER (WHERE has_function_privilege('authenticated', p.oid, 'EXECUTE'))||'|'||count(*) FILTER (WHERE has_function_privilege('public', p.oid, 'EXECUTE')) FROM pg_proc p WHERE p.proname IN ('hub_chat_motorista_setores','hub_chat_conversa_abrir','hub_chat_conversa_registrar','hub_chat_conversa_liberar','hub_chat_conversa_fixado','hub_chat_conversa_por_ticket','hub_cmv_webhook_registrar')")|$(own "SELECT has_function_privilege('authenticated', 'hub_chat_motorista_conta_elegivel()', 'EXECUTE')::text")" "7|0|false"

# --- webhook por chamadoId ---
own "UPDATE \"ContaMotoristaCmv\" SET ultimo_push_em = NULL" >/dev/null
mot "SELECT hub_chat_conversa_abrir(9);" >/dev/null   # A x 9: reserva nova
mot "SELECT hub_chat_conversa_registrar(9, '8', '$H2', 175888);" >/dev/null
SET_NOMES='{"6":"Financeiro","99":"Outro"}'
NT0="$(own "SELECT count(*) FROM \"NotificacaoMotorista\" WHERE cnpj_prestador='$A'")"
last_n() { own "SELECT titulo||'|'||link FROM \"NotificacaoMotorista\" WHERE cnpj_prestador='$A' ORDER BY id DESC LIMIT 1"; }
check "webhook por ticket: sem claim -> PERMISSAO_NEGADA (assinatura nova)" "$(tok "$(as '{"escopo":[]}' "SELECT hub_cmv_webhook_registrar('evc-x', ARRAY[]::text[], true, 175887, NULL);")")" "PERMISSAO_NEGADA"
check "webhook por ticket: conversa conhecida -> push, SEM depender de telefone" "$(wh "SELECT hub_cmv_webhook_registrar('evc-1', ARRAY[]::text[], true, 175887, '$SET_NOMES'::jsonb);")" "push"
check "webhook por ticket: titulo '<Setor> respondeu' e link /chat?setor=6" "$(last_n)" "Financeiro respondeu|/chat?setor=6"
check "webhook por ticket: nao_lidas=1 e ultimo_evento_em carimbado" "$(conv "nao_lidas||'|'||(ultimo_evento_em IS NOT NULL)::text" $A 6)" "1|true"
check "webhook por ticket: 2a resposta em < 2 min -> cooldown, mas CONTA a nao lida" "$(wh "SELECT hub_cmv_webhook_registrar('evc-2', ARRAY[]::text[], true, 175887, '$SET_NOMES'::jsonb);")|$(conv 'nao_lidas' $A 6)" "cooldown|2"
check "webhook por ticket: cooldown e POR CONVERSA (setor 9 dispara) e setor sem nome no mapa -> titulo generico" "$(wh "SELECT hub_cmv_webhook_registrar('evc-3', ARRAY[]::text[], true, 175888, '$SET_NOMES'::jsonb);")|$(last_n)" "push|Nova resposta no chat|/chat?setor=9"
check "webhook por ticket: mesmo eventoId -> repetido e NAO conta de novo" "$(wh "SELECT hub_cmv_webhook_registrar('evc-3', ARRAY[]::text[], true, 175888, NULL);")|$(conv 'nao_lidas' $A 9)" "repetido|1"
check "webhook por ticket: p_push=false -> registrado e nao_lidas intacta" "$(wh "SELECT hub_cmv_webhook_registrar('evc-4', ARRAY[]::text[], false, 175887, NULL);")|$(conv 'nao_lidas' $A 6)" "registrado|2"
check "webhook por ticket: p_setores que nao e objeto -> titulo generico (sem erro)" "$(own "UPDATE \"ChatMotoristaConversa\" SET ultimo_push_em=NULL WHERE setor_id=6" >/dev/null; wh "SELECT hub_cmv_webhook_registrar('evc-5', ARRAY[]::text[], true, 175887, '[1,2]'::jsonb);")|$(last_n)" "push|Nova resposta no chat|/chat?setor=6"
check "webhook por ticket: nome do setor com > 40 chars e truncado (titulo <= 60)" "$(own "UPDATE \"ChatMotoristaConversa\" SET ultimo_push_em=NULL WHERE setor_id=6" >/dev/null; wh "SELECT hub_cmv_webhook_registrar('evc-6', ARRAY[]::text[], true, 175887, jsonb_build_object('6', repeat('Z', 200)));" >/dev/null; own "SELECT char_length(titulo) FROM \"NotificacaoMotorista\" WHERE cnpj_prestador='$A' ORDER BY id DESC LIMIT 1")" "50"
check "setores do motorista: nao lidas por setor" "$(mot 'SELECT hub_chat_motorista_setores();' | jq -c .naoLidas)" '{"6":4,"9":1}'
check "abrir conversa pronta ZERA as nao lidas so daquele setor" "$(mot 'SELECT hub_chat_conversa_abrir(6);' >/dev/null; mot 'SELECT hub_chat_motorista_setores();' | jq -c .naoLidas)" '{"9":1}'
own "UPDATE \"ContaMotoristaCmv\" SET ultimo_push_em = NULL" >/dev/null
check "fallback por telefone (ticket sem conversa): push com titulo e link antigos" "$(wh "SELECT hub_cmv_webhook_registrar('evc-7', ARRAY['5541999990011'], true, 999999, '$SET_NOMES'::jsonb);")|$(last_n)" "push|Nova resposta no chat|/chat"
check "ticket sem conversa e sem telefone -> sem_vinculo" "$(wh "SELECT hub_cmv_webhook_registrar('evc-8', ARRAY[]::text[], true, 999999, NULL);")" "sem_vinculo"
check "por_ticket: conhecido -> conta+setor; desconhecido -> null; sem claim -> PERMISSAO_NEGADA" "$(wh "SELECT hub_chat_conversa_por_ticket(175887);" | jq -c '.setorId')|$(wh "SELECT hub_chat_conversa_por_ticket(1);")|$(tok "$(mot 'SELECT hub_chat_conversa_por_ticket(175887);')")" "6||PERMISSAO_NEGADA"
check "webhook por ticket: conversa de conta SEM Entregador ativo -> sem_vinculo (sem push)" "$(own "UPDATE \"Entregador\" SET ativo=false WHERE motorista_id=$(cid $A)" >/dev/null; wh "SELECT hub_cmv_webhook_registrar('evc-9', ARRAY[]::text[], true, 175887, NULL);")" "sem_vinculo"
own "UPDATE \"Entregador\" SET ativo=true WHERE motorista_id=$(cid $A)" >/dev/null

# --- allowlist do link ---
NID2="$(own "SELECT id FROM \"NotificacaoMotorista\" WHERE cnpj_prestador='$A' ORDER BY id DESC LIMIT 1")"
LNK2() { tok "$(own "UPDATE \"NotificacaoMotorista\" SET link='$1' WHERE id=$NID2" 2>&1 || true)"; }
check "link: /chat?setor=6 aceito" "$(LNK2 '/chat?setor=6')" ""
for ruim in '/chat?setor=' '/chat?setor=x' '/chat?setor=1&a=2' '/chat?setor=1234567890' '/chat?outro=1' '/chat?setor=1#x' 'https://evil.example/chat?setor=1' '/chat/?setor=1'; do
  check "link: '$ruim' recusado" "$(LNK2 "$ruim")" 'violates check constraint "notificacaomotorista_link_chk"'
done

echo "===================================================================="
echo "CHAT-MOTORISTA-DB${CHAT_NEG:+ (controle negativo: $CHAT_NEG)}: PASS=$passes FAIL=$fails"
if [ -n "${CHAT_NEG:-}" ]; then
  [ $fails -gt 0 ] && echo "controle negativo EFETIVO: o driver reprovou ($fails) sem a protecao" || echo "ATENCAO: controle negativo NAO reprovou nada — controle oco"
  exit 0
fi
echo "===================================================================="
exit $([ "$fails" -eq 0 ] && echo 0 || echo 1)
