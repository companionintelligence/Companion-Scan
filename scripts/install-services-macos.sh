#!/usr/bin/env bash
# Install the Companion Scan LaunchAgents on a Mac. scripts/install-services.sh runs this on macOS.
#
#   scripts/install-services.sh [--dry-run] [--uninstall]
#
# - Fills in the agent templates in deploy/launchd/ and writes them to ~/Library/LaunchAgents: the API server
#   (cscan-server), the built web app on `vite preview` (cscan-web) and the weekly certificate renewal (cscan-cert).
#   Each runs scripts/launchd-service.sh, which reads the env file the way systemd does on Linux.
# - The Node they run is nvm's install of the version in .node-version, else the node on PATH: launchd starts an
#   agent with no login shell, so the path is written into the agents. npm is the one beside that Node.
# - Seeds ~/.config/cscan/env from deploy/cscan.env.example if absent (readable by you alone, since it can hold
#   tokens), with OLLAMA_MODEL from the environment this runs in (else qwen3-vl:4b), and warns when the env file turns
#   on ALLOW_DEV_ORIGINS or CLIENT_LOGS_BROADCAST, which are for dev machines only.
# - The agents read that file alone, not the repo's .env, which `npm run server` reads. When there is a .env, this
#   names the settings in it that the env file lacks or sets to another value: names only, since a value can be a token.
# - Logs go to ~/Library/Logs/cscan/ (server.log, web.log, cert.log).
# - Loads each agent with `launchctl bootstrap gui/<uid>`, first unloading an older copy, so they start now, and at
#   every log-in from then on.
#
# --dry-run prints what it would write and run, and writes and runs nothing (launchctl included).
# --uninstall unloads the agents and removes them from ~/Library/LaunchAgents. The env file, the logs and the data
# stay. tests/unit/node/wp-launchd-services.test.ts runs this in dry-run mode, and for real under a scratch HOME with
# stand-in launchctl and plutil programs.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLIST_SRC="$REPO/deploy/launchd"
AGENT_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="$HOME/Library/Logs/cscan"
ENV_DIR="$HOME/.config/cscan"
ENV_FILE="$ENV_DIR/env"
LABEL_PREFIX="com.companionintelligence"
AGENTS="cscan-server cscan-web cscan-cert"
say() { echo "[install-services] $*"; }
die() { echo "[install-services] ERROR: $*" >&2; exit 1; }

DRY_RUN=0
UNINSTALL=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --uninstall) UNINSTALL=1 ;;
    *) die "unknown option: $arg (expected --dry-run or --uninstall; on macOS there is no --no-enable or --with-gdino)" ;;
  esac
done

GUI_DOMAIN="gui/$(id -u)"
[ "$DRY_RUN" = "1" ] && say "dry run: nothing is written, and launchctl is not run"

# Runs a command, or in a dry run says it would.
run() {
  if [ "$DRY_RUN" = "1" ]; then say "would run: $*"; else "$@"; fi
}

unload() { # label: stop the agent and unload it, if it is loaded
  if [ "$DRY_RUN" = "1" ]; then
    say "would run: launchctl bootout $GUI_DOMAIN/$1   (if it is loaded)"
  else
    launchctl bootout "$GUI_DOMAIN/$1" 2>/dev/null || true
  fi
}

if [ "$UNINSTALL" = "1" ]; then
  for agent in $AGENTS; do
    label="$LABEL_PREFIX.$agent"
    unload "$label"
    run rm -f "$AGENT_DIR/$label.plist"
  done
  say "agents removed. Kept: $ENV_FILE, $LOG_DIR, and the data in $REPO"
  exit 0
fi

# ── Node, npm and the PATH the agents get ───────────────────────────────────
NODE_VERSION="$(tr -d '[:space:]' < "$REPO/.node-version")"
NVM_NODE="${NVM_DIR:-$HOME/.nvm}/versions/node/v$NODE_VERSION/bin/node"
if [ -x "$NVM_NODE" ]; then
  NODE_BIN="$NVM_NODE"
else
  NODE_BIN="$(command -v node)" || die "no Node $NODE_VERSION from nvm and no node on PATH (nvm install $NODE_VERSION, then re-run)"
fi
# The server runs its TypeScript directly, which needs the Node that package.json's engines names.
"$NODE_BIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)' \
  || die "node $("$NODE_BIN" --version) at $NODE_BIN is older than 26 (nvm install $NODE_VERSION, then re-run)"
NODE_DIR="$(dirname "$NODE_BIN")"
if [ -x "$NODE_DIR/npm" ]; then NPM_BIN="$NODE_DIR/npm"; else NPM_BIN="$(command -v npm)" || die "npm not found beside $NODE_BIN or on PATH"; fi
# Homebrew's folders (Apple silicon, then Intel) for the tools the server's jobs run, then the system's.
SERVICE_PATH="$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
say "node: $NODE_BIN ($("$NODE_BIN" --version)); npm: $NPM_BIN"

# ── Hostname (as vite.config.ts resolves it, the Tailscale app's own CLI included) ──
HOSTNAME_TS="${TAILSCALE_HOSTNAME:-}"
if [ -z "$HOSTNAME_TS" ]; then
  for bin in tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do
    command -v "$bin" >/dev/null 2>&1 || continue
    HOSTNAME_TS="$("$bin" status --json 2>/dev/null | sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -1)" || true
    [ -n "$HOSTNAME_TS" ] && break
  done
fi
[ -n "$HOSTNAME_TS" ] || die "could not detect Tailscale hostname; set TAILSCALE_HOSTNAME"

# A value as sed's replacement text (| is the delimiter here) and, with xml, as plist text.
sed_text() { printf '%s' "$1" | sed -e 's/[\\|&]/\\&/g'; }
xml_text() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
fill() { # template: the plist with every placeholder filled in
  sed -e "s|__REPO__|$(sed_text "$(xml_text "$REPO")")|g" \
      -e "s|__NODE__|$(sed_text "$(xml_text "$NODE_BIN")")|g" \
      -e "s|__NPM__|$(sed_text "$(xml_text "$NPM_BIN")")|g" \
      -e "s|__ENV_FILE__|$(sed_text "$(xml_text "$ENV_FILE")")|g" \
      -e "s|__PATH__|$(sed_text "$(xml_text "$SERVICE_PATH")")|g" \
      -e "s|__LOGS__|$(sed_text "$(xml_text "$LOG_DIR")")|g" \
      "$1"
}

# ── Seed env file ────────────────────────────────────────────────────────────
# The model default is the Linux installer's copy of src/shared/model-catalog.ts's DEFAULT_MODEL_TAG.
SEED_MODEL="${OLLAMA_MODEL:-qwen3-vl:4b}"
seeded_env() { # the env file a first install writes: the template, filled in
  sed -e "s|__HOSTNAME__|$(sed_text "$HOSTNAME_TS")|g" \
      -e "s|__OLLAMA_MODEL__|$(sed_text "$SEED_MODEL")|g" \
      -e "s|__PATH__|$(sed_text "$SERVICE_PATH")|g" \
      "$REPO/deploy/cscan.env.example"
}
if [ -f "$ENV_FILE" ]; then
  say "keeping existing $ENV_FILE"
elif [ "$DRY_RUN" = "1" ]; then
  say "would write $ENV_FILE from deploy/cscan.env.example (TAILSCALE_HOSTNAME=$HOSTNAME_TS, OLLAMA_MODEL=$SEED_MODEL), readable by you alone"
else
  mkdir -p "$ENV_DIR"
  ( umask 077; seeded_env > "$ENV_FILE" )
  say "seeded $ENV_FILE (TAILSCALE_HOSTNAME=$HOSTNAME_TS, OLLAMA_MODEL=$SEED_MODEL)"
fi

# The dev-only switches, on in the env file the agents read: each lets more in than a box others reach should.
if [ -f "$ENV_FILE" ]; then
  for name in ALLOW_DEV_ORIGINS CLIENT_LOGS_BROADCAST; do
    if grep -Eq "^[[:space:]]*$name[[:space:]]*=[[:space:]]*[\"']?1[\"']?[[:space:]]*$" "$ENV_FILE"; then
      case "$name" in
        ALLOW_DEV_ORIGINS) why="the API then admits pages on localhost and on every private and tailnet address" ;;
        *) why="every phone's console records then go to everyone on the /events stream" ;;
      esac
      say "WARNING: $ENV_FILE sets $name=1, which is for dev machines only: $why. Remove the line unless this is one."
    fi
  done
fi

# ── The repo's .env ──────────────────────────────────────────────────────────
# `npm run server` reads the repo's .env (node --env-file-if-exists=.env); the agents read the env file alone. Prints
# two lines: the names .env sets that the env file (on stdin) does not, then those it sets to another value. Names
# only, since a value can be a token. The env file is read as launchd-service.sh reads it, and .env as Node does. Left
# out: VITE_ names, which the app build reads from .env itself, and the two dev-only switches above.
env_differences() {
  "$NODE_BIN" -e '
    const { readFileSync } = require("node:fs")
    const { parseEnv } = require("node:util")
    const agents = new Map()
    for (const raw of readFileSync(0, "utf8").split("\n")) {
      const line = raw.trim()
      const at = line.indexOf("=")
      if (line === "" || "#;".includes(line[0]) || at < 0) continue
      agents.set(line.slice(0, at).trim(), line.slice(at + 1).trim().replace(/^"(.*)"$|^\x27(.*)\x27$/s, "$1$2"))
    }
    const dev = parseEnv(readFileSync(process.argv[1], "utf8"))
    const names = Object.keys(dev).filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      .filter((name) => !name.startsWith("VITE_") && name !== "ALLOW_DEV_ORIGINS" && name !== "CLIENT_LOGS_BROADCAST")
      .sort()
    console.log(names.filter((name) => !agents.has(name)).join(", "))
    console.log(names.filter((name) => agents.has(name) && agents.get(name) !== dev[name]).join(", "))
  ' "$REPO/.env"
}
if [ -f "$REPO/.env" ]; then
  if [ -f "$ENV_FILE" ]; then
    differences="$(env_differences < "$ENV_FILE")" || differences=""
  else
    differences="$(seeded_env | env_differences)" || differences=""
  fi
  missing="$(printf '%s\n' "$differences" | sed -n 1p)"
  other="$(printf '%s\n' "$differences" | sed -n 2p)"
  if [ -n "$missing$other" ]; then
    say "NOTE: the agents read $ENV_FILE alone, not $REPO/.env, which \`npm run server\` reads."
    if [ -n "$missing" ]; then say "  .env sets, and the env file does not: $missing"; fi
    if [ -n "$other" ]; then say "  .env sets to another value: $other"; fi
    say "  Put in $ENV_FILE what this server needs (an OLLAMA_MODEL it has pulled: see \`ollama list\`). Once the agents"
    say "  run, \`launchctl kickstart -k $GUI_DOMAIN/$LABEL_PREFIX.cscan-server\` restarts the server with it."
  fi
fi

# ── Install and load the agents ─────────────────────────────────────────────
run mkdir -p "$AGENT_DIR" "$LOG_DIR"
for agent in $AGENTS; do
  label="$LABEL_PREFIX.$agent"
  dst="$AGENT_DIR/$label.plist"
  if [ "$DRY_RUN" = "1" ]; then
    say "would write $dst:"
    echo "----- begin $dst"
    fill "$PLIST_SRC/$label.plist"
    echo "----- end $dst"
  else
    fill "$PLIST_SRC/$label.plist" > "$dst"
    # launchd refuses a plist that group or others can write (launchctl(1)): a new file takes the umask, and one
    # written over keeps the mode it had.
    chmod 644 "$dst"
    plutil -lint -s "$dst" || die "$dst is not a valid property list"
    say "installed $dst"
  fi
done
for agent in $AGENTS; do
  label="$LABEL_PREFIX.$agent"
  unload "$label"
  # A `launchctl disable` left from before would keep it from starting.
  run launchctl enable "$GUI_DOMAIN/$label"
  if [ "$DRY_RUN" = "1" ]; then
    say "would run: launchctl bootstrap $GUI_DOMAIN $AGENT_DIR/$label.plist"
  else
    # An agent just unloaded can take a moment to be gone; bootstrap refuses until it is.
    for try in 1 2 3 4 5; do
      launchctl bootstrap "$GUI_DOMAIN" "$AGENT_DIR/$label.plist" && break
      [ "$try" = "5" ] && die "launchctl bootstrap $GUI_DOMAIN $AGENT_DIR/$label.plist failed"
      sleep 1
    done
    say "loaded $label"
  fi
done

[ "$DRY_RUN" = "1" ] && exit 0
say "agents loaded: they run now, and at every log-in. Check:"
echo "  launchctl print $GUI_DOMAIN/$LABEL_PREFIX.cscan-server | grep -E 'state|last exit'"
echo "  tail -f $LOG_DIR/server.log $LOG_DIR/web.log"
echo "  cat $LOG_DIR/cert.log      # the certificate agent's last run: it writes $REPO/$HOSTNAME_TS.crt"
echo "  curl -f https://$HOSTNAME_TS:5173/health"
