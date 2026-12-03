#!/bin/sh
# What each Companion Scan LaunchAgent runs on a Mac (deploy/launchd/, installed by scripts/install-services.sh).
#
#   scripts/launchd-service.sh server|web|cert
#
# launchd has no EnvironmentFile and no ExecStartPre, so this does for an agent what systemd does for the matching
# unit in deploy/systemd/: it reads the env file, then runs the role's steps from the repo root.
#   server  waits up to 60 s for Ollama when OLLAMA_HOST is set (it starts anyway), then runs node server/main.ts.
#   web     stops if no HTTPS certificate is fit to serve (scripts/check-cert.mjs says why), builds the app unless
#           CSCAN_SKIP_BUILD=1, waits up to 60 s for the API (it starts anyway), then runs `npm run preview`.
#   cert    renews the Tailscale certificate into the repo root (scripts/renew-cert.mjs).
#
# The plist names the env file (CSCAN_ENV_FILE) and the Node and npm to run (CSCAN_NODE, CSCAN_NPM). The env file is
# read the way systemd reads one: a line is NAME=value; blank lines and lines that start with # or ; are skipped;
# blanks around the name and the value are dropped, and so is one pair of quotes around the whole value. Nothing in a
# value is expanded or run, so BRUSH_DEVICE=DiscreteGpu(1), or a JSON value in quotes, arrives as written. A name the
# file sets wins over the plist's. Node's own folder goes first on PATH, so npm's `env node` finds the same Node.
# tests/unit/node/wp-launchd-services.test.ts runs it with stand-in programs.
set -eu

REPO="$(cd "$(dirname "$0")/.." && pwd)"
ROLE="${1:-}"
say() { echo "[launchd-service] $*" >&2; }

# Drops the blanks at both ends of $1.
trim() {
  t="${1#"${1%%[![:space:]]*}"}"
  printf '%s' "${t%"${t##*[![:space:]]}"}"
}

load_env_file() {
  while IFS= read -r line || [ -n "$line" ]; do
    line="$(trim "$line")"
    case "$line" in
      '' | '#'* | ';'*) continue ;;
      *=*) ;;
      *) continue ;;
    esac
    name="$(trim "${line%%=*}")"
    value="$(trim "${line#*=}")"
    case "$name" in
      '' | [0-9]* | *[!A-Za-z0-9_]*)
        say "skipped a line of $1 that names no variable"
        continue
        ;;
    esac
    case "$value" in
      \"*\") value="${value#\"}"; value="${value%\"}" ;;
      \'*\') value="${value#\'}"; value="${value%\'}" ;;
    esac
    export "$name=$value"
  done < "$1"
}

case "$ROLE" in
  server | web | cert) ;;
  *) echo "usage: launchd-service.sh server|web|cert" >&2; exit 2 ;;
esac

ENV_FILE="${CSCAN_ENV_FILE:-$HOME/.config/cscan/env}"
# As a systemd unit with an EnvironmentFile it cannot read: no start. launchd tries again after the agent's ThrottleInterval.
[ -f "$ENV_FILE" ] || { say "no env file at $ENV_FILE: run scripts/install-services.sh, or set CSCAN_ENV_FILE in the plist"; exit 1; }
load_env_file "$ENV_FILE"

NODE="${CSCAN_NODE:-node}"
NPM="${CSCAN_NPM:-npm}"
case "$NODE" in */*) PATH="$(dirname "$NODE"):$PATH"; export PATH ;; esac
cd "$REPO"

case "$ROLE" in
  server)
    # The soft gate cscan-server.service has: Ollama may still be starting at log-in, and the server copes without it.
    if [ -n "${OLLAMA_HOST:-}" ]; then "$REPO/scripts/wait-for-url.sh" "$OLLAMA_HOST/api/tags" 60 soft || true; fi
    exec "$NODE" server/main.ts
    ;;
  web)
    "$NODE" scripts/check-cert.mjs
    [ "${CSCAN_SKIP_BUILD:-}" = "1" ] || "$NPM" run build
    "$REPO/scripts/wait-for-url.sh" "http://127.0.0.1:${PORT:-8000}/health" 60 soft || true
    exec "$NPM" run preview
    ;;
  cert)
    exec "$NODE" scripts/renew-cert.mjs
    ;;
esac
