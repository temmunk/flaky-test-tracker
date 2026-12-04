#!/usr/bin/env bash
# Local end-to-end smoke: Postgres + web dev server + the built Action.
set -u
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

# The developer's shell may set DATABASE_URL for another project; this repo never reads it.
unset DATABASE_URL
export FLAKY_DATABASE_URL="${FLAKY_DATABASE_URL:-postgres://flaky:flaky@localhost:5432/flaky}"
export PUBLIC_URL="http://localhost:3000"
PORT=3000

TMP="$(mktemp -d)"
SERVER_PID=""

stop_server() {
  if command -v taskkill >/dev/null 2>&1; then
    # MSYS/Git Bash: killing pnpm leaves the node child alive, so kill whatever listens on the port, as a tree.
    for pid in $(netstat -ano 2>/dev/null | tr -d '\r' | awk -v p=":$PORT" '$2 ~ p"$" && $4=="LISTENING" {print $5}' | sort -u); do
      taskkill //T //F //PID "$pid" >/dev/null 2>&1
    done
  elif command -v lsof >/dev/null 2>&1; then
    lsof -ti "tcp:$PORT" 2>/dev/null | xargs -r kill -9 2>/dev/null
  fi
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" >/dev/null 2>&1
  SERVER_PID=""
  return 0
}
cleanup() { stop_server; rm -rf "$TMP"; }
trap cleanup EXIT

fail() { echo "SMOKE FAILED: $*" >&2; exit 1; }
port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; }

port_open && fail "port $PORT already in use; stop whatever is listening first"

pnpm db:up || fail "docker compose up"
pnpm --filter @flaky/db migrate || fail "migrate"

pnpm --filter web dev >"$TMP/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 120); do
  if curl -s -o /dev/null "http://localhost:$PORT/"; then break; fi
  sleep 1
done
curl -s -o /dev/null "http://localhost:$PORT/" || { tail -n 30 "$TMP/server.log" >&2; fail "dev server did not start"; }

# Unique repo id per run so the smoke is re-runnable against the same DB.
GITHUB_REPO_ID=$(( $(date +%s) * 1000 + RANDOM % 1000 ))
TOKEN="$(pnpm --silent --filter @flaky/db exec tsx "$ROOT/scripts/create-dev-repo.ts" "$GITHUB_REPO_ID" | tail -n 1)"
case "$TOKEN" in ftk_*) ;; *) fail "create-dev-repo did not print a token: $TOKEN" ;; esac

printf '{"repository":{"id":%s,"full_name":"acme/demo"}}' "$GITHUB_REPO_ID" >"$TMP/event.json"
: >"$TMP/summary.md"; : >"$TMP/output.txt"

run_action() { # $1 = run attempt
  env \
    GITHUB_EVENT_PATH="$TMP/event.json" GITHUB_EVENT_NAME=push \
    GITHUB_SHA=0123456789abcdef0123456789abcdef01234567 GITHUB_REF=refs/heads/main \
    GITHUB_WORKFLOW=smoke GITHUB_RUN_ID="$GITHUB_REPO_ID" GITHUB_RUN_ATTEMPT="$1" \
    GITHUB_REPOSITORY=acme/demo GITHUB_STEP_SUMMARY="$TMP/summary.md" GITHUB_OUTPUT="$TMP/output.txt" \
    INPUT_FILES="$ROOT/scripts/fixtures/junit-one-failure.xml" INPUT_FORMAT=auto \
    "INPUT_API-URL=http://localhost:$PORT" "INPUT_API-TOKEN=$TOKEN" INPUT_MATRIX="" INPUT_JOB=smoke \
    node "$ROOT/action/dist/index.js" 2>&1
}

expect_exit() { # $1 = label, $2 = expected, $3 = actual
  [ "$3" -eq "$2" ] || fail "$1: expected exit $2, got $3"
  echo "ok: $1 (exit $3)"
}

echo "--- attempt 1: unquarantined failure must fail the job"
OUT="$(run_action 1)"; RC=$?
echo "$OUT" | tail -n 3
expect_exit "attempt 1" 1 $RC
echo "$OUT" | grep -q "verdict: fail" || fail "attempt 1: output lacks \"verdict: fail\""

pnpm --silent --filter @flaky/db exec tsx "$ROOT/scripts/quarantine-test.ts" "$GITHUB_REPO_ID" "subtracts" || fail "quarantine insert"

echo "--- attempt 2: failure is quarantined, job must pass"
OUT="$(run_action 2)"; RC=$?
echo "$OUT" | tail -n 3
expect_exit "attempt 2" 0 $RC
echo "$OUT" | grep -q "verdict: pass" || fail "attempt 2: output lacks \"verdict: pass\""

stop_server
echo "--- attempt 3: server down, must fall back to fail-on-any-failure"
OUT="$(run_action 3)"; RC=$?
echo "$OUT"
expect_exit "attempt 3" 1 $RC
# Coupled to the fallback reason text in action/src/decide.ts; update both together.
echo "$OUT" | grep -qi "fallback" || fail "attempt 3: output does not mention fallback"

echo "SMOKE OK"
