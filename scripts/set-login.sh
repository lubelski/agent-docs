#!/usr/bin/env bash
# Ask for the person's username and password, put them in .env, and restart the app with them.
# The password is not shown, and does not appear in the shell history or the process list.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "No .env here. Copy .env.example to .env first." >&2; exit 1; }

# .env holds the values in single quotes, where these two characters could end the value early.
check() {
  case "$2" in
    '') echo "The $1 cannot be empty." >&2; exit 1 ;;
    *[\'\\]*) echo "The $1 cannot contain ' or \\." >&2; exit 1 ;;
  esac
}

read -r -p 'Username: ' user
check username "$user"
read -r -p "Name shown on comments [$user]: " name
name="${name:-$user}"
check name "$name"
read -r -s -p 'Password (not shown): ' pass; echo
check password "$pass"
read -r -s -p 'Password again: ' again; echo
[ "$pass" = "$again" ] || { echo "The passwords differ. Nothing was changed." >&2; exit 1; }

umask 077
new="$(mktemp .env.XXXXXX)"
trap 'rm -f "$new"' EXIT
{
  grep -vE '^(AGENT_DOCS_USER|AGENT_DOCS_PASS|AGENT_DOCS_DISPLAY_NAME)=' .env || true
  printf "AGENT_DOCS_USER='%s'\nAGENT_DOCS_PASS='%s'\nAGENT_DOCS_DISPLAY_NAME='%s'\n" "$user" "$pass" "$name"
} > "$new"
mv "$new" .env

docker compose up -d --wait
echo "Done. Sign in as $user."
