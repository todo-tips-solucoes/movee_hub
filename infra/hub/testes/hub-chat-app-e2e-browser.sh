#!/usr/bin/env bash
# =============================================================================
# hub-chat-app-e2e-browser.sh — feature chat-motorista, FASE 8.2.1: E2E de BROWSER da tela "Chat do app" do hub.
# Stack EFEMERO hub-test-* (db+postgrest+backend) e frontend_v2 (`next build && next start`) num container oficial do
# Playwright; login REAL, so /api/v1/hub/chat-app stubado (contrato completo). CMV desligado. Nao toca producao.
# Uso: infra/hub/testes/hub-chat-app-e2e-browser.sh
# =============================================================================
set -uo pipefail

HUB_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_DIR="$(cd "$HUB_DIR/../.." && pwd)"
FRONTEND_DIR="$REPO_DIR/app_homologacao/frontend_v2"
ENV_FILE="${HUB_TEST_ENV:-/var/lib/hub_secrets/.env.hub.test}"
COMPOSE="$HUB_DIR/compose.hub.test.yml"
RUNID="$(date +%s)-$$"
PROJECT="hub-test-chatapp-$RUNID"
PW="$PROJECT-pw"
TMP="$(mktemp -d)"
PLAYWRIGHT_IMAGE="mcr.microsoft.com/playwright:v1.61.1-jammy"

. "$HUB_DIR/scripts/lib.sh"
DB_USER="$(get_var HUB_DB_USER "$ENV_FILE")"; DB_NAME="$(get_var HUB_DB_NAME "$ENV_FILE")"
PGRST_JWT_SECRET_VAL="$(get_var PGRST_JWT_SECRET "$ENV_FILE")"
[ -n "$DB_USER" ] && [ -n "$DB_NAME" ] && [ -n "$PGRST_JWT_SECRET_VAL" ] || { echo "variaveis ausentes em $ENV_FILE" >&2; exit 2; }
export POSTGREST_API_KEY="$PGRST_JWT_SECRET_VAL"
# token de teste: so deste run, so no ambiente do compose efemero (nunca impresso)
CMV_EMPRESA_TOKEN="$(openssl rand -hex 24)"; export CMV_EMPRESA_TOKEN
export CMV_API_BASE_URL="" CMV_CHAT_TOKEN=""

dc() { docker compose -f "$COMPOSE" -p "$PROJECT" --env-file "$ENV_FILE" "$@"; }
psql_t() { dc exec -T db psql -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"; }
own() { psql_t -tAc "$1" 2>&1 | tr -d '\r'; }
node_e() { dc exec -T backend node -e "$1" "${@:2}"; }

fails=0; passes=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; passes=$((passes + 1)); else echo "FAIL: $1 (obtido='$2' esperado='$3')"; fails=$((fails + 1)); fi; }

cleanup() {
  echo; echo "=== cleanup ==="
  docker rm -f "$PW" >/dev/null 2>&1 || true
  dc down -v --rmi local --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$TMP"
  if ! git -C "$FRONTEND_DIR" diff --quiet -- package-lock.json 2>/dev/null; then
    echo "AVISO: package-lock.json do frontend_v2 alterado pelo container — revertendo" >&2
    git -C "$FRONTEND_DIR" checkout -- package-lock.json
  fi
  echo "=== sobras hub-test-* (deve ser 0) ==="
  docker ps -a --format '{{.Names}}' | grep '^hub-test-' || echo "(nenhum container)"
  docker volume ls --format '{{.Name}}' | grep '^hub-test-' || echo "(nenhum volume)"
  echo "=== df -h / DEPOIS ==="; df -h /
}
trap cleanup EXIT

echo "=== df -h / e swap ANTES ==="; df -h /; swapon --show
[ "$(awk '/MemAvailable/{print $2}' /proc/meminfo)" -ge 2097152 ] || { echo "ABORTADO: RAM disponivel < 2Gi" >&2; exit 2; }
[ "$(awk '/SwapFree/{print $2}' /proc/meminfo)" -ge 1048576 ] || { echo "ABORTADO: swap livre < 1Gi" >&2; exit 2; }
[ "$(df -Pk / | awk 'NR==2{print $4}')" -ge 20971520 ] || { echo "ABORTADO: disco livre < 20Gi" >&2; exit 2; }

"$HUB_DIR/scripts/preflight.sh" -f "$COMPOSE" -p "$PROJECT" -e "$ENV_FILE" || { echo "preflight abortou"; exit 1; }
mkdir -p "$HUB_DIR/mocks/push-mock/tls"
dc up -d --wait db
dc up -d --wait postgrest
"$HUB_DIR/scripts/migrate.sh" -f "$COMPOSE" -p "$PROJECT" -e "$ENV_FILE" >"$TMP/migrate.log" 2>&1 || { echo "FAIL: migrate"; tail -30 "$TMP/migrate.log"; exit 1; }
grep -q "0136_chat_motorista.sql" "$TMP/migrate.log" || { echo "FAIL: 0136 nao aplicada"; exit 1; }
dc kill -s SIGUSR1 postgrest >/dev/null 2>&1 || true
DOCKER_BUILDKIT=0 dc build --memory=2g backend >"$TMP/build.log" 2>&1 || { echo "FAIL: build backend"; tail -60 "$TMP/build.log"; exit 1; }
dc up -d --wait backend

# ------------------------------ seed sintetico ------------------------------
SENHA='SenhaSinteticaChat#1'
HASH="$(node_e "require('bcrypt').hash(process.argv[1],10).then(h=>{process.stdout.write(h);process.exit(0);});" "$SENHA" 2>/dev/null | tr -d '[:space:]')"
[ -n "$HASH" ] || { echo "FAIL: hash bcrypt"; exit 1; }
TEL_SEMEADO=5541999999999   # o sender da fixture (554199999999) ganha o 9o digito nas variantes
CPF=12345678909
psql_t -q <<SQL >"$TMP/seed.log" 2>&1 || { echo "FAIL: seed"; cat "$TMP/seed.log"; exit 1; }
INSERT INTO "EmpresaGrupoMovee" (id_empresa) VALUES (6) ON CONFLICT DO NOTHING;
INSERT INTO "Usuario" (email, senha_hash, nome, ativo) VALUES ('chat-admin@example.test','$HASH','Admin Chat',true);
INSERT INTO "UsuarioEntidade" (usuario_id, empresa_id, papel_id, ativo)
  VALUES ((SELECT id FROM "Usuario" WHERE email='chat-admin@example.test'), 6, (SELECT id FROM "Papel" WHERE nome='admin_entidade'), true);
INSERT INTO "ModuloEntidade" (modulo_id, empresa_id, ativo) SELECT m.id, 6, true FROM "Modulo" m WHERE m.codigo = 'chat_app';
UPDATE "Entregador" SET motorista_id = NULL WHERE motorista_id IN (SELECT id FROM "ContaMotorista" WHERE cnpj_prestador !~ '^91');
DELETE FROM "ContaMotorista" WHERE cnpj_prestador !~ '^91';
INSERT INTO "ContaMotorista" (cnpj_prestador, nome, telefone, ativo) VALUES ('91000000000001','Ana Teste','$TEL_SEMEADO', true);
INSERT INTO "Entregador" (id_empresa, id_externo, nome, motorista_id)
  SELECT 6, gen_random_uuid(), 'Ana Teste', id FROM "ContaMotorista" WHERE cnpj_prestador='91000000000001';
INSERT INTO "EntregadorDocumento" (entregador_id, id_empresa, cpf, origem)
  SELECT id, 6, '$CPF', 'CARGA_INICIAL' FROM "Entregador" WHERE nome='Ana Teste';
SQL
CNPJ_A=91000000000001

# (antes do frontend subir) o backend cacheia os modulos da entidade: reinicia para enxergar o chat_app ligado no seed
dc restart backend >/dev/null 2>&1; dc up -d --wait backend >/dev/null 2>&1

# ------------------------------ frontend_v2 (proxy) ------------------------------
NET="$(docker network ls --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Name}}' | head -1)"
[ -n "$NET" ] || { echo "FAIL: rede do projeto"; exit 1; }
docker run -d --name "$PW" --memory=2g --network "$NET" -e CI=true -v "$FRONTEND_DIR:/work" -w /work "$PLAYWRIGHT_IMAGE" tail -f /dev/null >/dev/null || { echo "FAIL: container"; exit 1; }
echo "df -h / antes do build do frontend_v2:"; df -h /
docker exec -e NODE_ENV=production -e APP_ENV=dev -e BACKEND_URL=http://backend:3000 -e HUB_BACKEND_URL=http://backend:3000/api \
  "$PW" bash -lc 'cd /work && npm run build > /tmp/build-hub.log 2>&1 || { echo BUILD_HUB_FAILED; tail -80 /tmp/build-hub.log; exit 1; }' || exit 1
docker exec -d -e NODE_ENV=production -e APP_ENV=dev -e BACKEND_URL=http://backend:3000 -e HUB_BACKEND_URL=http://backend:3000/api \
  "$PW" bash -lc 'cd /work && npx next start -p 3005 -H 0.0.0.0 > /tmp/start-hub.log 2>&1'
ok=""; for _ in $(seq 1 40); do docker exec "$PW" curl -sf -o /dev/null http://127.0.0.1:3005/hub/login && { ok=1; break; }; sleep 1; done
[ -n "$ok" ] || { echo "FRONTEND_NAO_SUBIU"; docker exec "$PW" tail -30 /tmp/start-hub.log; exit 1; }


EVID_DIR="$REPO_DIR/docs/specs/chat-motorista/evidencias"; mkdir -p "$EVID_DIR"
RUN_LOG="$EVID_DIR/hub-chat-app-e2e-browser-run-$(date -u +%Y%m%dT%H%M%SZ).log"
docker exec -e CI=true -e HUB_E2E_BASE_URL=http://127.0.0.1:3005 -e CHAT_ADMIN_EMAIL=chat-admin@example.test -e "CHAT_ADMIN_SENHA=$SENHA" \
  "$PW" bash -lc 'cd /work && npx playwright test -c playwright.config.hub-chat-app.ts' 2>&1 | tee "$RUN_LOG"
PW_EXIT=${PIPESTATUS[0]}
echo "log: $RUN_LOG"
if [ "$PW_EXIT" = "0" ]; then echo "HUB-CHAT-APP-E2E-BROWSER: OK"; else echo "HUB-CHAT-APP-E2E-BROWSER: FALHOU (exit=$PW_EXIT)" >&2; fi
exit "$PW_EXIT"
