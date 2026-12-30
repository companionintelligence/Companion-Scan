#!/bin/sh
# What the Docker image starts with: the server runs as the image's node user (uid 1000), not as root.
#
#   ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/bin/sh", "/app/scripts/docker-entrypoint.sh"] then CMD ["node", "server/main.ts"]
#
# Started as root, the image's default, it first gives node the folders the server writes, then runs the command as
# node through setpriv (util-linux, in the Debian base). Images before this one ran the server as root, so an install
# that keeps its data in bind mounts (a Companion Hub keeps scans, worlds, summaries and places so) has folders and
# files root made and node could not write. Only the entries node does not own yet are changed, so a start after the
# first walks the folders and changes nothing. A data folder that is a link is walked where it leads. A link inside one
# is changed itself and never followed. The walk stays on each folder's own file system. If a change fails (a mount
# that refuses chown, such as NFS with root_squash), the server runs as root as it did before and the log says why: the
# data then stays writable. So it does when node still cannot write a folder after the change: a mount may take chown
# and change nothing (SMB with no Unix extensions), or the folder may sit where node cannot reach it.
#
# Files of the operator's own that the server reads are never given: a certificate (TLS_CERT_FILE, TLS_KEY_FILE), the
# key of a second Hub (SCAN_BURST_KEY_FILE) and the compute pool's roster and key (SCAN_COMPUTE_DIR). They are read
# where they are, maybe from a folder other services share. When node cannot read one (a key at mode 600 that root
# owns), the server runs as root too, as before, so HTTPS, the second Hub and the pool still work.
#
# Started as another user (docker run --user, or `user:` in a compose file), it runs the command as that user and
# changes nothing.
#
# The folders are the server's defaults, relative to the working folder (/app) as the server reads them. When set, the
# settings name them instead: SCANS_DIR, SESSIONS_DIR, PROJECT_MEDIA_DIR, WORLDS_DIR, SUMMARIES_DIR, the folder of
# PROJECTS_FILE, TLS_DIR, WORKER_GROUPS_DIR and TILE_CACHE_DIR. tests/unit/node/docker_entrypoint.test.ts holds them to
# server/main.ts.
set -eu

if [ "$(id -u)" != 0 ]; then exec "$@"; fi

say() { echo "[entrypoint] $*" >&2; }
# Runs a command as node, as the server will run: as_node test -r <file>.
as_node() { setpriv --reuid=node --regid=node --init-groups -- "$@"; }
given=1
app="$(pwd -P)"

# Gives node every entry under $1 that node does not own yet, then checks that node can write there. The folder is taken
# where it really is, through any link, so `..`, `/app/.` or a link to / is seen for what it is: the working folder and /
# are never given whole. A setting that names one of them (PROJECTS_FILE=projects.json) keeps the server root instead.
give() {
  [ -n "$1" ] || return 0
  mkdir -p "$1" || { given=0; return 0; }
  real="$(CDPATH='' cd -P -- "$1" && pwd -P)" || { given=0; return 0; }
  case "$real" in
    / | "$app") ;;
    *) find "$real" -xdev \( ! -user node -o ! -group node \) -exec chown -h node:node {} + || { given=0; return 0; } ;;
  esac
  as_node test -w "$real" || { say "the node user cannot write $1"; given=0; }
}

# The TLS folder is named even when TLS_DIR is unset: the Dockerfile and docs/operations/DEPLOY.md keep the certificate
# on a volume of its own at .runtime/tls, which the walk of .runtime does not enter, being another file system.
for dir in "${SCANS_DIR:-./scans}" "${SESSIONS_DIR:-}" "${PROJECT_MEDIA_DIR:-}" "${WORLDS_DIR:-./worlds}" \
  "${SUMMARIES_DIR:-./summaries}" ./.runtime "${TLS_DIR:-./.runtime/tls}" "${WORKER_GROUPS_DIR:-}" "${TILE_CACHE_DIR:-}"; do
  give "$dir"
done
# PROJECTS_FILE unset keeps the Places file in the worlds folder (server/places_file.ts).
if [ -n "${PROJECTS_FILE:-}" ]; then give "$(dirname "$PROJECTS_FILE")"; fi

# An earlier image kept the Places in the app folder. DEPLOY.md once had them copied back there (/app/projects.json).
# While the worlds folder holds no Places file the server reads that one (server/places_file.ts). It moves it into the
# worlds folder only when that folder is the app's own and the file is no link. Then it logs the move itself. Elsewhere it
# goes on saving into the app folder, which node cannot write, so every Place save fails. Neither /app nor the file is
# given to node: the log says where the file belongs and the server still runs as node.
legacy="$app/projects.json"
if [ -z "${PROJECTS_FILE:-}" ] && { [ -e "$legacy" ] || [ -L "$legacy" ]; }; then
  worlds="${WORLDS_DIR:-./worlds}"
  case "$worlds" in /*) ;; *) worlds="$app/${worlds#./}" ;; esac
  kept="$worlds/places/projects.json"
  # Compared as the server compares them, by the path's spelling (path.resolve), not where links lead.
  own="$(realpath -ms -- "$worlds" 2>/dev/null)" || own="$worlds"
  if [ -e "$kept" ] || [ -L "$kept" ]; then
    say "$legacy is not read: the server keeps the Places in $kept. If $legacy holds Places that file lacks, add them" \
      "there. Then remove it (docker exec <container> rm $legacy)"
  elif [ "$own" != "$app/worlds" ] || [ -L "$legacy" ] || [ ! -f "$legacy" ]; then
    say "WARNING: $legacy holds Places in the app folder, which no volume keeps and the node user cannot write." \
      "Move it into the worlds volume as $kept, as docs/operations/DEPLOY.md shows, then restart. Or set PROJECTS_FILE"
  fi
fi

# Keeps the server root when node cannot read $1, a file of the operator's own that setting $2 names.
must_read() {
  if [ -n "$1" ] && [ -e "$1" ] && ! as_node test -r "$1"; then
    say "the node user cannot read $1, named by $2"
    given=0
  fi
}
must_read "${TLS_CERT_FILE:-}" TLS_CERT_FILE
must_read "${TLS_KEY_FILE:-}" TLS_KEY_FILE
must_read "${SCAN_BURST_KEY_FILE:-}" SCAN_BURST_KEY_FILE
# The coordinator's private folder (docs/operations/SCAN_COMPUTE.md): its roster and the key it shows each worker.
if [ -n "${SCAN_COMPUTE_DIR:-}" ]; then
  must_read "$SCAN_COMPUTE_DIR/pool.json" SCAN_COMPUTE_DIR
  must_read "$SCAN_COMPUTE_DIR/tls/peer.key" SCAN_COMPUTE_DIR
fi

if [ "$given" = 0 ]; then
  say "the node user could not have every file the server needs (above), so the server runs as root, as before this image"
  exec "$@"
fi
export HOME=/home/node USER=node LOGNAME=node
exec setpriv --reuid=node --regid=node --init-groups -- "$@"
