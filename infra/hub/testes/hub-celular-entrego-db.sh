#!/usr/bin/env bash
# =============================================================================
# hub-celular-entrego-db.sh — prova EM BANCO da 0140 (celular da conta completado pelo enriquecimento da EntreGô).
# Stack EFEMERO (hub-test-*), aplica TODAS as migrations; gatilho real (stub nao ve gatilho). Nao toca producao.
# Cobre: so preenche vazio · nunca sobrescreve · grafias (mascara, sem 55) · numero de outra
# conta (inclusive sem o 9) · numero compartilhado entre contas vazias · invalido · vinculo tardio · backfill idempotente
# (reaplicar a 0140; contas que dividem o numero na EntreGo; inativa fora) · grafia inversa 12x13 · fila do contato no CMV.
# Controles negativos (so neste stack; guarda anti-oco ABORTA se a reversao nao aplicou):
#   CEL_NEG=sobrescreve -> UPDATE sem "telefone IS NULL"     CEL_NEG=ambiguo -> sem a checagem de numero de outra conta
#   CEL_NEG=ambiguo_entrego -> sem a checagem de numero na EntreGo de outra conta
# Uso: infra/hub/testes/hub-celular-entrego-db.sh
# =============================================================================
set -uo pipefail

HUB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${HUB_TEST_ENV:-/var/lib/hub_secrets/.env.hub.test}"
COMPOSE="$HUB_DIR/compose.hub.test.yml"
PROJECT="hub-test-celent-$(date +%s)-$$"
TMP="$(mktemp -d)"
M=0140_celular_motorista_da_entrego.sql

. "$HUB_DIR/scripts/lib.sh"
DB_USER="$(get_var HUB_DB_USER "$ENV_FILE")"; DB_NAME="$(get_var HUB_DB_NAME "$ENV_FILE")"
[ -n "$DB_USER" ] && [ -n "$DB_NAME" ] || { echo "HUB_DB_USER/HUB_DB_NAME ausentes em $ENV_FILE" >&2; exit 2; }

dc() { docker compose -f "$COMPOSE" -p "$PROJECT" --env-file "$ENV_FILE" "$@"; }
cleanup() { dc down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

"$HUB_DIR/scripts/preflight.sh" -f "$COMPOSE" -p "$PROJECT" -e "$ENV_FILE" || { echo "preflight abortou"; exit 1; }
echo "subindo db efemero ($PROJECT)..."
dc up -d --wait db
"$HUB_DIR/scripts/migrate.sh" -f "$COMPOSE" -p "$PROJECT" -e "$ENV_FILE" >"$TMP/migrate.log" 2>&1 \
  || { echo "FAIL: migrate"; tail -30 "$TMP/migrate.log"; exit 1; }
grep -q "$M" "$TMP/migrate.log" || { echo "FAIL: $M nao aplicada"; exit 1; }

psql_t() { dc exec -T db psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"; }
own() { psql_t -tAc "$1"; }
fails=0; passes=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; passes=$((passes + 1)); else echo "FAIL: $1 (obtido='$2' esperado='$3')"; fails=$((fails + 1)); fi; }

# --- controle negativo: reversao SO neste stack, com guarda anti-oco -----------------------------
FN='hub_conta_telefone_da_entrego(integer)'
if [ -n "${CEL_NEG:-}" ]; then
  case "$CEL_NEG" in
    sobrescreve) SED='s/ WHERE id = p_conta AND telefone IS NULL;/ WHERE id = p_conta;/; s/PERFORM 1 FROM "ContaMotorista" WHERE id = p_conta AND telefone IS NULL;/PERFORM 1 FROM "ContaMotorista" WHERE id = p_conta;/'; SUME='AND telefone IS NULL' ;;
    ambiguo)     SED='s/IF EXISTS (SELECT 1 FROM "ContaMotorista" WHERE telefone IN (v, v_alt) AND id <> p_conta)/IF false/'; SUME='telefone IN \(v, v_alt\) AND id <> p_conta' ;;
    ambiguo_entrego) SED='s/OR EXISTS (SELECT 1 FROM "Entregador" e/OR false AND EXISTS (SELECT 1 FROM "Entregador" e/'; SUME='OR EXISTS \(SELECT 1 FROM "Entregador"' ;;
    *) echo "CEL_NEG desconhecido: $CEL_NEG"; exit 2 ;;
  esac
  psql_t -tA -c "SELECT pg_get_functiondef('$FN'::regprocedure);" > "$TMP/fn.sql"; cp "$TMP/fn.sql" "$TMP/fn.orig"
  sed -i "$SED" "$TMP/fn.sql"
  cmp -s "$TMP/fn.orig" "$TMP/fn.sql" && { echo "ABORTA: a reversao nao alterou a funcao (controle OCO)"; exit 1; }
  psql_t -q < "$TMP/fn.sql" >/dev/null
  own "SELECT pg_get_functiondef('$FN'::regprocedure) ~ '$SUME'" | grep -q f || { echo "ABORTA: '$SUME' ainda no corpo vivo (controle OCO)"; exit 1; }
  echo "NEG $CEL_NEG: conferido no corpo vivo"
fi

# ============================ fixtures SINTETICAS ============================
J() { printf '{"dadosPessoais":{"telefone":"%s"}}' "$1"; } # payload da EntreGo so com o telefone
psql_t -q <<SQL >"$TMP/seed.log" 2>&1 || { echo "FAIL: seed"; cat "$TMP/seed.log"; exit 1; }
UPDATE "Entregador" SET motorista_id = NULL;
DELETE FROM "ContaMotoristaCmv";
DELETE FROM "ContaMotorista" WHERE cnpj_prestador !~ '^92';
INSERT INTO "ContaMotorista" (cnpj_prestador, nome, telefone, ativo) VALUES
  ('92000000000001','A vazio',         NULL,            true),
  ('92000000000002','B tem celular',   '5541988880002', true),
  ('92000000000004','D numero de B',   NULL,            true),
  ('92000000000005','E compartilha',   NULL,            true),
  ('92000000000006','F compartilha',   NULL,            true),
  ('92000000000007','G invalido',      NULL,            true),
  ('92000000000008','H vinculo tardio',NULL,            true),
  ('92000000000009','I sem 55',        NULL,            true),
  ('92000000000010','K nao enriquecido',NULL,           true),
  ('92000000000011','L compartilha',   NULL,            true),
  ('92000000000012','M compartilha',   NULL,            true),
  ('92000000000013','N tem 12 digitos','554177770014',  true),
  ('92000000000014','O grafia inversa',NULL,            true),
  ('92000000000015','P inativa',       NULL,            false);
-- entregadores ainda SEM enriquecimento (o gatilho so age quando ele chega)
INSERT INTO "Entregador" (id_empresa, id_externo, nome, motorista_id)
  SELECT 9201, gen_random_uuid(), cm.nome, cm.id FROM "ContaMotorista" cm WHERE cm.cnpj_prestador ~ '^92' AND cm.cnpj_prestador <> '92000000000008';
INSERT INTO "Entregador" (id_empresa, id_externo, nome, motorista_id) VALUES (9201, gen_random_uuid(), 'H tardio', NULL);
DELETE FROM "ContaMotoristaCmv";
SQL

conta() { own "SELECT coalesce(telefone,'-')||'|'||coalesce(telefone_origem,'-') FROM \"ContaMotorista\" WHERE cnpj_prestador='$1'"; }
enriquece() { # enriquece <filtro-sql-do-entregador> <telefone>
  own "UPDATE \"Entregador\" SET dados_entrego_json='$(J "$2")'::jsonb, dados_entrego_enriquecidos_em=now() WHERE $1" >/dev/null
}
ent() { echo "motorista_id=(SELECT id FROM \"ContaMotorista\" WHERE cnpj_prestador='$1')"; }

enriquece "$(ent 92000000000001)" '(41) 99999-0001'
check "A: vazio recebe o celular da EntreGo (mascara removida, origem marcada)" "$(conta 92000000000001)" "5541999990001|entrego"
check "A: contato do CMV entra na fila" "$(own "SELECT count(*) FROM \"ContaMotoristaCmv\" WHERE conta_motorista_id=(SELECT id FROM \"ContaMotorista\" WHERE cnpj_prestador='92000000000001')")" "1"

enriquece "$(ent 92000000000002)" '5541977770002'
check "B: celular existente nunca e sobrescrito" "$(conta 92000000000002)" "5541988880002|-"


enriquece "$(ent 92000000000004)" '554188880002' # o celular de B, sem o 9
check "D: numero de outra conta (outra grafia) -> fica vazio" "$(conta 92000000000004)" "-|-"

enriquece "$(ent 92000000000005)" '5541955550005'
enriquece "$(ent 92000000000006)" '5541955550005'
check "F: numero que ja e de E -> F fica vazio" "$(conta 92000000000006)" "-|-"
# E recebeu antes de F existir na EntreGo (ordem do mundo real); o que importa: F nao herda o numero de E
check "E/F: nenhum numero em duas contas" "$(own "SELECT count(*) FROM (SELECT telefone FROM \"ContaMotorista\" WHERE telefone IS NOT NULL GROUP BY telefone HAVING count(*)>1) x")" "0"

enriquece "$(ent 92000000000007)" '123'
check "G: numero invalido -> fica vazio" "$(conta 92000000000007)" "-|-"

enriquece "nome='H tardio'" '5541944440008'
check "H: enriquecido sem vinculo -> nada ainda" "$(conta 92000000000008)" "-|-"
own "UPDATE \"Entregador\" SET motorista_id=(SELECT id FROM \"ContaMotorista\" WHERE cnpj_prestador='92000000000008') WHERE nome='H tardio'" >/dev/null
check "H: vinculo tardio preenche" "$(conta 92000000000008)" "5541944440008|entrego"

enriquece "$(ent 92000000000009)" '41933330009'
check "I: numero sem o 55 ganha o 55" "$(conta 92000000000009)" "5541933330009|entrego"

check "K: sem enriquecimento -> fica vazio" "$(conta 92000000000010)" "-|-"

enriquece "$(ent 92000000000014)" '5541977770014' # N guarda a grafia de 12 digitos (sem o 9)
check "O: numero de outra conta na grafia inversa (12 x 13) -> fica vazio" "$(conta 92000000000014)" "-|-"

enriquece "$(ent 92000000000011)" '5541922220011'
enriquece "$(ent 92000000000012)" '5541922220011'
check "L/M em tempo real: L (primeiro) recebe, M fica vazia" "$(conta 92000000000011)/$(conta 92000000000012)" "5541922220011|entrego/-|-"

enriquece "$(ent 92000000000015)" '5541911110015'
check "P inativa: o gatilho preenche (vale para todas)" "$(conta 92000000000015)" "5541911110015|entrego"

# backfill: zera A e I e reaplica a 0140 inteira (o que a producao faz); depois reaplica de novo (idempotente)
# L volta a vazia: as duas (L e M) agora tem o mesmo numero na EntreGo ANTES do backfill; P inativa volta a vazia
own "UPDATE \"ContaMotorista\" SET telefone=NULL, telefone_origem=NULL WHERE cnpj_prestador IN ('92000000000001','92000000000009','92000000000011','92000000000015')" >/dev/null
# reaplica a 0140; em controle negativo, a funcao recriada pela 0140 volta a receber a reversao ANTES do backfill
# (sem isso o CREATE OR REPLACE desfaria o controle e ele ficaria oco)
reaplica() {
  if [ -n "${CEL_NEG:-}" ]; then
    { sed -n '1,/^-- 4\. Backfill/p' "$HUB_DIR/migrations/$M"; cat "$TMP/fn.sql"; echo ";"; sed -n '/^-- 4\. Backfill/,$p' "$HUB_DIR/migrations/$M"; } | psql_t -q -f - 2>&1
  else
    psql_t -q -f - < "$HUB_DIR/migrations/$M" 2>&1
  fi | grep -oE '0140: [0-9]+' | grep -oE '[0-9]+$'
}
N1="$(reaplica)"
check "backfill: reaplicar a 0140 preenche as 2 contas vazias com EntreGo" "$N1" "2"
check "backfill: A de volta" "$(conta 92000000000001)" "5541999990001|entrego"
check "backfill: L e M com o mesmo numero na EntreGo -> nenhuma recebe" "$(conta 92000000000011)/$(conta 92000000000012)" "-|-/-|-"
check "backfill: inativa nao e preenchida" "$(conta 92000000000015)" "-|-"
N2="$(reaplica)"
check "backfill: 2a reaplicacao nao muda nada (idempotente)" "$N2" "0"
check "B continua intacto apos 2 reaplicacoes" "$(conta 92000000000002)" "5541988880002|-"
check "CHECK de origem recusa valor fora de 'entrego'" "$(own "UPDATE \"ContaMotorista\" SET telefone_origem='x' WHERE cnpj_prestador='92000000000001'" 2>&1 | grep -c contamotorista_telefone_origem_chk)" "1"

echo "===================================================================="
echo "CELULAR-ENTREGO-DB${CEL_NEG:+ (controle negativo: $CEL_NEG)}: PASS=$passes FAIL=$fails"
if [ -n "${CEL_NEG:-}" ]; then
  [ $fails -gt 0 ] && echo "controle negativo EFETIVO: o driver reprovou ($fails) sem a protecao" || echo "ATENCAO: controle negativo NAO reprovou nada — controle oco"
  exit 0
fi
exit $([ "$fails" -eq 0 ] && echo 0 || echo 1)
