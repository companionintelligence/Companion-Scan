#!/bin/sh
# What the Docker image starts with: the server runs as the image's node user (uid 1000), not as root.
#
#   ENTRYPOINT ["/bin/sh", "/app/scripts/docker-entrypoint.sh"] then CMD ["node", "server/main.ts"]
#
# Started as root, the image's default, it first gives node the folders the server writes, then runs the command as
# node through setpriv (util-linux, in the Debian base). Images before this one ran the server as root, so an install
# that keeps its data in bind mounts (a Companion Hub keeps scans, worlds, summaries and places so) has folders and
# files root made and node could not write. Only the entries node does not own yet are changed, so a start after the
# first walks the folders and changes nothing. A link is changed itself and never followed. The walk stays on each
# folder's own file system. If a change fails (a mount that refuses chown, such as NFS with root_squash), the server
# runs as root as it did before and the log says why: the data then stays writable.
#
# A certificate of the operator's own (TLS_CERT_FILE, TLS_KEY_FILE) is never given: it is read where it is, maybe from a
# folder other services share. When node cannot read it (a key at mode 600 that root owns), the server runs as root
# too, as before, so HTTPS still starts.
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
given=1

# Gives node every entry under $1 that node does not own yet. The working folder and / are never given whole.
give() {
  case "$1" in '' | . | ./ | / | "$PWD" | "$PWD/") return 0 ;; esac
  mkdir -p "$1" || { given=0; return 0; }
  find "$1" -xdev \( ! -user node -o ! -group node \) -exec chown -h node:node {} + || given=0
}

# The TLS folder is named even when TLS_DIR is unset: the Dockerfile and docs/operations/DEPLOY.md keep the certificate
# on a volume of its own at .runtime/tls, which the walk of .runtime does not enter, being another file system.
for dir in "${SCANS_DIR:-./scans}" "${SESSIONS_DIR:-}" "${PROJECT_MEDIA_DIR:-}" "${WORLDS_DIR:-./worlds}" \
  "${SUMMARIES_DIR:-./summaries}" ./.runtime "${TLS_DIR:-./.runtime/tls}" "${WORKER_GROUPS_DIR:-}" "${TILE_CACHE_DIR:-}"; do
  give "$dir"
done
# PROJECTS_FILE unset keeps the Places file in the worlds folder (server/places_file.ts).
if [ -n "${PROJECTS_FILE:-}" ]; then give "$(dirname "$PROJECTS_FILE")"; fi

for file in "${TLS_CERT_FILE:-}" "${TLS_KEY_FILE:-}"; do
  if [ -n "$file" ] && [ -e "$file" ] && ! setpriv --reuid=node --regid=node --init-groups -- test -r "$file"; then
    say "the node user cannot read $file, named by TLS_CERT_FILE or TLS_KEY_FILE"
    given=0
  fi
done

if [ "$given" = 0 ]; then
  say "the node user could not have every file the server needs (above), so the server runs as root, as before this image"
  exec "$@"
fi
export HOME=/home/node USER=node LOGNAME=node
exec setpriv --reuid=node --regid=node --init-groups -- "$@"
