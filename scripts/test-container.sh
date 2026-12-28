#!/usr/bin/env bash
# Baseline: does docker-compose.yml run as written?
set -euo pipefail
cd "$(dirname "$0")/.."
uname -m; id; docker version --format '{{.Server.Version}}'; docker compose version
printf 'AGENT_DOCS_USER=tester\nAGENT_DOCS_PASS=test-password\nAGENT_DOCS_TOKEN=ad_test_token\n' > .env
docker compose up -d --build
sleep 8
docker compose ps -a
docker compose logs --tail 30
ls -lan data
docker image ls
docker volume ls
curl -fsS http://127.0.0.1:4173/api/health
