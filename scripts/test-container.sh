#!/usr/bin/env bash
# Build and run a throwaway copy of the compose setup, then check that data survives a
# recreate, that a backup restores, and that nothing is left in Docker volumes.
# Needs Docker with Compose, and port 4173 free.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
export COMPOSE_PROJECT_NAME=agent-docs-container-test
base=http://127.0.0.1:4173

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker compose ps -a || true; docker compose logs --tail 40 || true; fi
  docker compose down --timeout 10 >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}

fail() { echo "FAIL: $*" >&2; exit 1; }
api() { curl -fsS -H 'Authorization: Bearer ad_test_token' -H 'Content-Type: application/json' "$@"; }
cli() { docker compose exec -T agent-docs node dist/server/server/cli.js "$@"; }

git -C "$repo" ls-files -z --cached --others --exclude-standard | (cd "$repo" && tar --null -T - -cf -) | tar -xf - -C "$work"
cd "$work"
trap cleanup EXIT

cp .env.example .env
{
  echo "AGENT_DOCS_PASS='test-\$password'"
  echo "AGENT_DOCS_TOKEN='ad_test_token'"
  echo "AGENT_DOCS_UID=$(id -u)"
  echo "AGENT_DOCS_GID=$(id -g)"
} >> .env

echo "== A missing data folder is a clear error"
docker compose build --quiet
if docker compose up -d 2> up-error.txt; then fail "started without ./data"; fi
grep -q 'bind source path does not exist' up-error.txt || { cat up-error.txt; fail "unexpected error"; }

echo "== Starts and becomes healthy"
mkdir data backups
docker compose up -d --wait --wait-timeout 60
[ "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/docs")" = 401 ] || fail "documents readable without a login"
curl -fsS -o /dev/null -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"test-$password"}' "$base/api/auth/login"
curl -fsS "$base/" | grep -q '<div id="root">' || fail "web page not served"
api -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' "$base/mcp" | grep -q read_document || fail "MCP tools missing"

echo "== The login can be changed"
printf '%s\n' alex 'Alex B' 'new $pass "word" #1' 'new $pass "word" #1' | scripts/set-login.sh
curl -fsS -H 'Content-Type: application/json' \
  -d '{"username":"alex","password":"new $pass \"word\" #1"}' "$base/api/auth/login" | grep -q 'Alex B' || fail "new login refused"
grep -q "^AGENT_DOCS_TOKEN='ad_test_token'" .env || fail "the token was lost"
[ "$(stat -c %a .env)" = 600 ] || fail ".env is readable by others"
if printf '%s\n' alex '' one two | scripts/set-login.sh 2> /dev/null; then fail "accepted two different passwords"; fi

echo "== Data survives a recreate, and the container stops cleanly"
api -o /dev/null -d '{"title":"Kept","slug":"kept","content":"# Kept"}' "$base/api/docs"
docker compose stop --timeout 10
[ "$(docker inspect -f '{{.State.ExitCode}}' "$(docker compose ps -aq)")" = 0 ] || fail "did not stop cleanly"
docker compose up -d --wait --wait-timeout 60 --force-recreate
api -o /dev/null "$base/api/docs/kept"

echo "== A backup restores"
cli backup
# Only a signed-in person can delete a document. The cookie is passed by hand because it may be marked Secure.
cookie="$(curl -fsS -o /dev/null -D - -H 'Content-Type: application/json' \
  -d '{"username":"alex","password":"new $pass \"word\" #1"}' "$base/api/auth/login" \
  | tr -d '\r' | sed -n 's/^[Ss]et-[Cc]ookie: \([^;]*\).*/\1/p')"
curl -fsS -o /dev/null -X DELETE -H "Cookie: $cookie" "$base/api/docs/kept"
backup="$(ls backups/agent-docs-*.db | tail -1)"
docker compose down
rm -f data/agent-docs.db-wal data/agent-docs.db-shm
cp "$backup" data/agent-docs.db
docker compose up -d --wait --wait-timeout 60
api -o /dev/null "$base/api/docs/kept"

echo "== No Docker volumes"
[ -z "$(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}' "$(docker compose ps -q)")" ] || fail "a Docker volume is mounted"
docker image ls agent-docs
echo "All container checks passed on $(uname -m)."
