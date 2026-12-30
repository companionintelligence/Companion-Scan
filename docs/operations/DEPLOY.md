# Deploying Companion Scan as a persistent server (Linux + systemd, macOS + launchd)

Turn any Linux box on your tailnet into an always-on scan server: production
web bundle over HTTPS on `:5173`, the API server (Node) on `:8000`, GPU inference via the
system Ollama service, weekly cert renewal. A Mac runs the same services as LaunchAgents:
see [macOS (launchd)](#macos-launchd). Nothing here is needed for the
laptop dev workflow (`npm start` still works unchanged).

## Architecture

```
phone (Safari / Chrome over Tailscale)
  └── https://<host>.ts.net:5173      cscan-web    (vite preview, prod bundle,
        │                                           TLS cert + API proxy)
        └── http://127.0.0.1:8000     cscan-server (Node API: infer, scans,
              │                                     worlds, sessions, jobs)
              └── http://127.0.0.1:11434  ollama.service (system unit, GPU0)
                     └── LingBot-Map torch worker (spawned per job, GPU1)
```

`vite preview` inherits `server.https`/`proxy` from `vite.config.ts`, so the
production server has the exact TLS + same-origin proxy wiring phones use in
dev — no HMR, faster loads.

## One-time setup

```bash
# 0. Prereqs: node ≥26.13 (nvm install 26.15.1), tailscale up, and lingering so
#    user services run without a login session:
sudo loginctl enable-linger $USER

# 1. HTTPS cert for this machine (from the repo root; certs are gitignored):
tailscale cert <your-machine>.<tailnet>.ts.net
#    If it fails with an operator error: sudo tailscale set --operator=$USER

# 2. If the system ollama.service is crash-looping or its model store is
#    empty while your user store has the models (see the script header):
sudo scripts/fix-ollama.sh          # kills rogue serve, migrates store,
                                    # pins GPU0 + 16k ctx via drop-in

# 3. Install + enable everything:
scripts/install-services.sh
```

The installer:
- substitutes absolute `node`/`npm` paths into the unit templates (user units
  don't get your login PATH), and stops if that `node` is older than 26
- seeds `~/.config/cscan/env` from `deploy/cscan.env.example` (hostname
  auto-detected from `tailscale status`), merging `~/.config/cscan/env.lingbot`
  if the LingBot-Map setup produced one
- enables `cscan-server`, `cscan-web`, and the weekly `cscan-cert.timer`

**A box installed before wave 18** (when the server ran on Deno) still has a `cscan-server` unit
that starts the `deno` binary, and that unit fails on its next restart. Re-run the installer under
Node 26 (`nvm install 26.15.1`, then `scripts/install-services.sh`), after `npm ci`. It rewrites the
units in `~/.config/systemd/user/`, reloads systemd and keeps the existing `~/.config/cscan/env`. A unit
that is already running is not restarted by it: `systemctl --user restart cscan-server`.

**When you change the Node version**, also change the Node folder in the `PATH=` line of
`~/.config/cscan/env`, which the installer keeps, then restart both services:
`systemctl --user restart cscan-server cscan-web`. The web service and the Node scripts the server
starts find Node through that line.

## Configuration

All box-local config lives in `~/.config/cscan/env` (never in the repo):

| Var | Meaning |
|-----|---------|
| `TAILSCALE_HOSTNAME` | HTTPS hostname phones use (must match the cert); also a name the API answers to (`server/host_check.ts`; `tests/unit/server/host_check_server.test.ts`) and, unless `ALLOWED_ORIGIN_PREFIX` is set, the host of the default 4D callback base (`tests/unit/server/ingest_stream_server.test.ts`) |
| `ALLOWED_ORIGIN_PREFIX` | Origin accepted by CORS + used in share links; its host is also a name the API answers to (`server/host_check.ts`; `tests/unit/server/host_check_server.test.ts`), and it is the default 4D callback base (`tests/unit/server/ingest_stream_server.test.ts`) |
| `PORT` | API server port (default 8000) |
| `LISTEN_HOST` | Address the API server listens on (default `127.0.0.1`, this box only; see **Who can reach the API**, below) |
| `HTTPS_PORT` | HTTPS beside `PORT`, for phones (unset: off; the Docker image sets `8443`; see **HTTPS for phones without Vite**, below) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | A certificate of your own for `HTTPS_PORT` (unset: a self-signed one, kept in `TLS_DIR`, default `./.runtime/tls`) |
| `TLS_HOSTS` | Names and addresses the self-signed certificate must carry besides the machine's own |
| `INFERENCE_MODE` | `ollama` \| `onnx` \| `mock` \| `libreyolo26` \| `grounding-dino` |
| `OLLAMA_MODEL` | vision model tag (install candidates with `npm run setup:models`, pick with `npm run bench:models`) |
| `OLLAMA_NO_THINK` | `auto` (default) \| `think-false` \| `prefill`: how a thinking model is kept from reasoning (see [Switching the vision model](#switching-the-vision-model)) |
| `CSCAN_SKIP_BUILD` | `1` = skip `vite build` on cscan-web restart |
| `SESSION_SECRET` | Key that signs sign-in sessions. Unset: made on the first start and kept in the worlds folder (see **Signed-in phones stay signed in**, below) |
| `APP_BASE_URL` | Public origin sign-in sends people back to. Unset: the page the person opened, as Vite forwards it (see **Where sign-in sends people back to**, below) |
| `HUB_TRUSTED_PROXY_CIDRS` | Proxies besides this box whose `X-Forwarded-*` headers the API believes (default none; see **Where sign-in sends people back to**, below) |
| `LINGBOT_MAP_PYTHON` / `LINGBOT_MAP_MODEL_PATH` | reconstruction worker |
| `HIP_VISIBLE_DEVICES` | GPU for the LingBot worker (`1`; Ollama is pinned to `0` via its own drop-in) |
| `BRUSH_BIN` | Brush CLI for the `splat-train` job (default `~/brush/target/release/brush-cli`) |
| `BRUSH_DEVICE` | wgpu adapter pin for Brush (default *unset* = let wgpu choose; **not** HIP — see below) |
| `BRUSH_TRAIN_ITERS` / `BRUSH_SH_DEGREE` / `BRUSH_MAX_RES` | Brush training knobs (defaults `15000` / `2` / `1280`) |

Apply config changes: `systemctl --user restart cscan-server cscan-web`.

**HTTPS for phones without Vite.** The Docker image runs no Vite: the API server serves the scanner,
the editor and the API itself, over HTTP on `8000` and over HTTPS on `8443`. A browser gives a page the
camera and WebXR only over HTTPS, so phones use `8443`:

```bash
docker run -p 8000:8000 -p 8443:8443 -e TLS_HOSTS=192.168.1.20 \
  -v cscan-scans:/app/scans -v cscan-worlds:/app/worlds -v cscan-summaries:/app/summaries \
  -v cscan-tls:/app/.runtime/tls <image>
```

The three data volumes hold the scans, the worlds (Places among them) and the walk summaries the phone
sends.

The image starts `tini` first, so `docker stop` and `docker restart` reach the server at once. A job it
was running is run again when the server starts.

The server runs as the image's `node` user (uid 1000), not root. At each start the image's entrypoint
(`scripts/docker-entrypoint.sh`) first gives `node` every file in the data folders it does not own yet,
such as those the server wrote as root under earlier images. Every start walks those folders. Only
the first one after the update changes anything: some seconds for a scans folder of hundreds of
thousands of files. A volume that refuses `chown` (read-only, or NFS with `root_squash`) leaves the
server running as root, as before, with a line in the log that says so. So does a folder `node` still
cannot write after the change, as on an SMB mount that takes `chown` without changing anything. So does
a `TLS_CERT_FILE`, `TLS_KEY_FILE` or `SCAN_BURST_KEY_FILE` that `node` cannot read, or the `pool.json`
or `tls/peer.key` of a `SCAN_COMPUTE_DIR`, such as a key at mode 600 that root owns: the image reads
these files where they are and never changes their owner. Started with `--user`, the image runs as that
user and changes nothing (`tests/unit/node/docker_entrypoint.test.ts`).

A container keeps only what is on a volume. The Places (names, addresses, map positions, areas and floors) are
`places/projects.json` in the worlds folder, so the worlds volume above holds them. `PROJECTS_FILE` names another file;
its folder must exist and be on a volume, and a mount of the file alone does not work, since a save replaces the file.

**Coming from an image that kept Places in the app folder.** Its Places are in `/app/projects.json`, which no volume
holds, so removing that container loses them. Copy the file out first, then into the new container's worlds volume as
`places/projects.json`, where the server reads it (`server/places_file.ts`):

```bash
mkdir places
docker cp <old container>:/app/projects.json places/projects.json
docker cp places <new container>:/app/worlds/   # after starting the new container
docker restart <new container>
```

With `WORLDS_DIR` set, copy `places` into that folder instead of `/app/worlds`. With `PROJECTS_FILE` set, copy the file
to the path it names. `docker cp` reads a container path from `/`, not from the working folder, so put `/app/` before a
relative one: `WORLDS_DIR=data/worlds` is `/app/data/worlds`. `docker cp` makes no missing folder above a file, so the
step copies the whole `places` folder. The copy replaces any Places the new container has saved. The copy keeps the
owner it had on the host (root's when it comes from a tar stream). The restart gives it to the server's `node` user. A
container started with `--user` changes no owner at the restart, so when that owner is not the `--user` one, give the
folder to that user yourself, or every Place save fails:
`docker exec -u 0 <new container> chown -R <uid>:<gid> /app/worlds/places`. Do not copy it into `/app`, as this page
once said: `node` cannot write there, so with `WORLDS_DIR` off `/app/worlds` every Place save fails. A
`/app/projects.json` the server does not move makes the entrypoint log, at each start, where the file belongs
(`tests/unit/node/docker_entrypoint.test.ts`). On a Companion Hub, copy the file out before updating the app. Then put
it in the app's data folder as `data/places/projects.json`. An install without Docker needs nothing: `./projects.json`
is moved at the next start. One whose `WORLDS_DIR` is another folder, or whose `projects.json` is a link, goes on using
it where it is.

Then open `https://<this machine's address>:8443/` on the phone and accept the warning the first time.
The certificate is self-signed and lasts a year; the volume keeps it, so the phone's exception holds
across restarts. One kept from before that writes its curve out instead of naming it (macOS's `openssl`
made such ones, and Chrome and Android refuse them) is made again at the next start, so a phone warns once
more. For one a browser trusts, set `TLS_CERT_FILE` and `TLS_KEY_FILE` and restart after renewing them.
A page served on this port may open the server's WebSockets; the Host check (**Which names the API
answers to**, below) applies to it as to the plain port. With sign-in off, anyone who reaches the port
can read, change and delete every scan, and the start log says so. Tests:
`tests/unit/server/https_listen.test.ts`, `tests/unit/server/https_server.test.ts`.

**The detection service (optional).** `scripts/install-services.sh --with-gdino` also installs
`cscan-gdino`: Grounding DINO behind `POST /detect` on `:8010`, run by `~/.venvs/cv-gpu/bin/python`
unless `GDINO_PYTHON` names another interpreter. It reads the `GDINO_*` settings from the same env
file. Its default `GDINO_HOST=127.0.0.1` serves this box only; set it to the box's Tailscale address
(`tailscale ip -4`) to serve the tailnet without exposing the LAN. Logs: `journalctl --user -u
cscan-gdino -f`. Setup and contract: [GPU_BACKENDS.md](GPU_BACKENDS.md#the-detection-service-grounding-dino).

**Who can reach the API.** `cscan-server` listens on `127.0.0.1:8000` unless `LISTEN_HOST` names
another address (`server/listen_host.ts`), so only this box reaches port 8000, the API's own
plain-HTTP port. Phones and browsers come in through `cscan-web` on `:5173`, which forwards the API
routes to it (`vite.config.ts`). Before `LISTEN_HOST`, the server listened on every interface (S-03
of the 2026-12-02 iOS review). After an update, a caller on another machine that used port 8000
itself gets connection refused: a Quest or Android development build pointed at `http://<box>:8000`,
a 4D service whose `FDANYONE_CALLBACK_BASE` is `http://<box>:8000`, or `API_URL=http://<box>:8000`
from a laptop (`device:preflight`, `test:house`). Point it at `https://<box>.ts.net:5173`, or set
`LISTEN_HOST`: `0.0.0.0` for every interface, or the box's Tailscale address (`tailscale ip -4`) for
the tailnet without the LAN. With one address, set `API_TARGET=http://<that address>:8000` in the
env file too, because `cscan-web` looks for the API at `localhost`, which is `127.0.0.1` or `::1`
(and its start waits up to a minute for `http://127.0.0.1:$PORT/health` before going on without
it). A value that is not an IP address stops the server at start. The Docker image sets
`LISTEN_HOST=0.0.0.0`, since its published port is the way in. Tests:
`tests/unit/server/listen_host.test.ts`, `tests/unit/server/listen_host_server.test.ts`.

**Sign-in is what protects the scans.** The loopback default closes port 8000 and nothing else.
`cscan-web` listens on every interface and forwards the scan, Place, session and job routes, so with
sign-in off, when no route asks who is calling, anyone on the same LAN or tailnet who reaches `:5173`
can still read, change and delete every scan and Place, `DELETE /scans?confirm=delete-all` included
(`tests/unit/server/listen_host.test.ts` reads the bind and the routes from `vite.config.ts` and
`package.json`). On a network you share, turn sign-in on (`PORTAL_OIDC_ENABLED` with
`OIDC_ISSUER_URL`): the data routes then ask for a Companion session, and `/scans` answers 401
without one (`tests/unit/server/listen_host_server.test.ts`). Or firewall `:5173` so only the
tailnet reaches it. With `LISTEN_HOST` off the loopback address and sign-in off, the server prints
`WARNING: LISTEN_HOST is …` at start and serves anyway: refusing to start would break the boxes that
open the port on purpose. Vite does the same for `:5173`: once it listens off the loopback address,
it asks the API whether sign-in is on. With sign-in off it asks whether `SCAN_REQUIRE_AUTH=1` keeps
every caller out. If neither does, `cscan-web` (or `npm start`) prints
`[vite] WARNING: Vite listens on every interface …` once, whatever `LISTEN_HOST` is
(`tests/unit/server/page_listen_warning_vite_server.test.ts`). In Docker the
published port is the only way in, so publishing it on `127.0.0.1` or a private network
(`docker run -p 127.0.0.1:8000:8000`) keeps other machines out.

**Signed-in phones stay signed in.** A session lasts seven days, and every restart used to end it: with
`SESSION_SECRET` unset, each start signed sessions with a key of its own (S-05 of the 2026-12-02 iOS review). Now,
with sign-in on and `SESSION_SECRET` unset or blank, the first start makes the key and keeps it in the server's worlds
folder (`WORLDS_DIR`) as `.session-secret`, readable by the server's user alone, and every later start reads it back
(`server/session_secret.ts`). The worlds folder already holds the worlds' member tokens; back it up and protect it
alike. The key is never logged, and Vite's file server refuses the file under any spelling. `SESSION_SECRET`, when
set, is used instead, and no file is made. To sign everyone out, stop the server, delete the file and start it again.
Tests: `tests/unit/server/session_secret.test.ts` (a token from before a restart is accepted after it),
`tests/unit/node/wp-vite-file-server.test.ts`.

**Where sign-in sends people back to.** Every request `cscan-web` forwards reaches the API from 127.0.0.1, with the
API's own name as its Host. So Vite says in `X-Forwarded-Host`, `-Proto` and `-For` which page and which client the
request came from (`xfwd` in `vite.config.ts`, which first drops any such headers the client sent), and the API believes
them from a loopback address and from the addresses in `HUB_TRUSTED_PROXY_CIDRS` alone (`server/forwarded.ts`). With
`APP_BASE_URL` unset, a phone that opened `https://<mac>.ts.net:5173` is sent back there by the Companion Account
redirect, the device sign-in address and the share links; each phone has its own sign-in rate-limit bucket and its own
address on the device approval page; and the session cookie is `Secure`, since the phone's connection is HTTPS. A
forwarded host counts only when it is a name the API answers to (below), so a forged one cannot send a sign-in to
another site. Tests: `tests/unit/server/sign_in_vite_server.test.ts` (the real API behind the real `vite` and
`vite preview`), `tests/unit/server/forwarded.test.ts`.

A request that reaches the API's port from another machine, which `LISTEN_HOST` off the loopback address allows, brings
no forwarded header the API believes: its sign-in comes back to `http://` and the name it asked for, which CI-Portal
does not accept. With sign-in on, `APP_BASE_URL` unset and `LISTEN_HOST` off the loopback address, the server prints
`WARNING: sign-in is on, APP_BASE_URL is unset …` at start. Behind a reverse proxy of your own on another address, list
the proxy in `HUB_TRUSTED_PROXY_CIDRS` (`10.0.0.2/32`; a range such as `fd00::/8` works too), or set `APP_BASE_URL` to
the HTTPS address people open. In Docker, which runs no Vite and sets `LISTEN_HOST=0.0.0.0`, do one or the other. On a
Companion Hub from v0.3.2 the Hub sets both ([COMPANION_HUB.md](COMPANION_HUB.md#the-proxies-in-front-of-the-app)). Test:
`tests/unit/server/forwarded_server.test.ts`.

**Which names the API answers to.** A page on another site can point a name it owns at this box
(DNS rebinding) and have the browser send its requests here, so the API refuses a request whose
`Host` header names a host it is not reached by with `421`, before any route runs and the WebSocket
upgrade included (S-06 of the 2026-12-02 iOS review, `server/host_check.ts`). It answers an IP
address, such as the box's LAN and tailnet addresses; `localhost`, which `cscan-web` names when it
forwards (`API_TARGET`'s default is `http://localhost:8000`); a name of one label, as a container is reached by on a Docker
network; `TAILSCALE_HOSTNAME`; the hosts of `ALLOWED_ORIGIN_PREFIX`, `APP_BASE_URL` and
`FDANYONE_CALLBACK_BASE`; and on a Companion Hub the names the Hub writes into the app's env:
`APP_LOCAL_DOMAIN`, `APP_DOMAIN` and `APP_BASE_HOST`, and the names in `HUB_GATEWAY_ALLOWED_HOSTS`
(Hub v0.3.17 and later), where one after a leading dot, such as `.ts.net`, stands for every name
under it. On a Hub that writes no such list the server answers `host.docker.internal` and every
name under `.ts.net`, `.local`, `.lan`, `.home`, `.home.arpa` and `.internal` instead (see
`docs/operations/COMPANION_HUB.md`). Each name is answered on any port. The server log names each
name it refuses, once, and says how to allow it: when callers reach the box by another name, such
as a LAN DNS name, set `ALLOWED_ORIGIN_PREFIX` to that name's origin, with the scheme and port its
pages are served on (`https://<name>:5173` through `cscan-web`). That setting is also the base of
share links and of the default 4D callback, so when the pages are served on another name, set
`FDANYONE_CALLBACK_BASE` to the origin they are served on. On a Hub the app's env is the Hub's to
write, so there the line says instead which names the Hub gives.
The JSON routes also answer `415` to a body not sent as `application/json`, since a page on another
site may send a form or `text/plain` with no CORS preflight. Neither stops such a page from sending
a POST with no body, or an upload, to a box its browser can reach: sign-in is what stops those
(above). Tests: `tests/unit/server/host_check.test.ts`, `tests/unit/server/host_check_server.test.ts`,
`tests/unit/server/json_body_server.test.ts`.

## Day-to-day

```bash
systemctl --user status cscan-server cscan-web      # health at a glance
journalctl --user -u cscan-server -f                # API logs (infer timing, jobs)
journalctl --user -u cscan-web -f                   # build + preview logs
journalctl -u ollama -f                             # model load/GPU logs
curl -fs https://$TAILSCALE_HOSTNAME:5173/health    # end-to-end probe
npm run logs:watch                                  # live phone-side console
                                                    # (pages loaded with ?debug=remote,
                                                    # server started with CLIENT_LOGS_BROADCAST=1)
```

**Dev iteration on the same box** (HMR instead of the prod bundle):

```bash
systemctl --user stop cscan-web cscan-server
npm start                        # dev servers, same URLs
systemctl --user start cscan-server cscan-web       # back to persistent mode
```

**Updating the deployment**: `git pull && systemctl --user restart cscan-web`
(the unit rebuilds the bundle on start unless `CSCAN_SKIP_BUILD=1`).

**A box whose units predate the certificate check** (#350), whose
`~/.config/systemd/user/cscan-web.service` has no `check-cert.mjs` line, takes one more step after
the pull: re-run `scripts/install-services.sh` under Node 26, then
`systemctl --user restart cscan-web`. The installer rewrites the units, reloads systemd and keeps
`~/.config/cscan/env`. It also enables and starts `cscan-server`, `cscan-web` and
`cscan-cert.timer`, so on a box whose units are stopped on purpose (**Dev iteration on the same
box**, above) run it with `--no-enable`, which starts nothing, and leave out the restart. Leave out
`--with-gdino` too: #350 did not change `cscan-gdino.service`, and without the flag the installer
leaves that unit as it is. Until the installer has run, the old unit runs the new `vite preview`,
which will not start while every certificate pair for the host is unfit (all expired, say): the unit
rebuilds the app before each try (unless `CSCAN_SKIP_BUILD=1`) and tries again 3 s after each
refusal, for as long as no pair is fit to serve. From #350 on, `cscan-web` refuses before the build
and stays failed after five refused starts in a minute, and `cscan-cert` starts it again once it
has renewed the pair (`tests/unit/node/wp-tailscale-cert.test.ts`).

## macOS (launchd)

On a Mac the three services run as LaunchAgents: `com.companionintelligence.cscan-server` (the API server),
`com.companionintelligence.cscan-web` (the built app on `vite preview`, `:5173`) and
`com.companionintelligence.cscan-cert` (the certificate renewal). Each starts when you log in, so after a restart the
server is back once you log in, not before. Until S-05 of the 2026-12-02 iOS review the installer set up systemd units
only, and on a Mac nothing started the server again or renewed its certificate.

```bash
# 0. Prereqs: Node from nvm (nvm install 26.15.1, the version in .node-version), npm ci in the repo, and the
#    Tailscale app logged in, with HTTPS certificates on for the tailnet. Keep the repo out of ~/Documents,
#    ~/Desktop, ~/Downloads and iCloud Drive: macOS keeps a process launchd starts out of those folders.
ollama list                                               # the models this Mac has pulled
scripts/install-services.sh --dry-run                     # what it would write and run; it writes and runs nothing
OLLAMA_MODEL=<a pulled tag> scripts/install-services.sh   # write the agents and load them: they start now
```

On a Mac `scripts/install-services.sh` runs `scripts/install-services-macos.sh`, which:
- fills in the templates in `deploy/launchd/` with the repo's path, nvm's Node of `.node-version` (else the `node` on
  `PATH`) and the `npm` beside it, the env file and the log folder, and writes them to `~/Library/LaunchAgents`;
- seeds `~/.config/cscan/env` from `deploy/cscan.env.example`, as on Linux, readable by you alone, and keeps one that
  is there. Its `OLLAMA_MODEL` is the one you give the installer, else `qwen3-vl:4b`, which this Mac may not have
  pulled;
- warns when that file turns on `ALLOW_DEV_ORIGINS` or `CLIENT_LOGS_BROADCAST`, which are for dev machines only: the
  first admits pages on localhost and on every private and tailnet address, the second sends every phone's console
  records to everyone on the `/events` stream;
- names the settings the repo's `.env` has that the env file lacks or sets to another value (names only, never
  values): see **Settings**, below;
- writes each agent readable by all and writable by you alone, since launchd refuses one that others can write, checks
  it with `plutil -lint`, then unloads an older copy and loads the new one with `launchctl bootstrap gui/<uid>`, trying
  again a second later, up to five times, while launchd still holds the copy it unloaded.

`--uninstall` unloads the agents and removes them; the env file, the logs and the data stay. `--no-enable` and
`--with-gdino` are Linux options.

Each agent runs `scripts/launchd-service.sh`, which reads `~/.config/cscan/env` the way systemd reads an env file
(nothing in a value is expanded or run) and does what the matching unit does:
- `cscan-server` waits up to a minute for Ollama when `OLLAMA_HOST` is set, then runs `node server/main.ts`. It is
  started again 10 s after it stops with an error.
- `cscan-web` runs `scripts/check-cert.mjs` and stops if no certificate is fit to serve, builds the app unless
  `CSCAN_SKIP_BUILD=1`, waits up to a minute for the API, then runs `npm run preview`. It is started again 30 s after
  it stops with an error, so it comes up once the certificate is renewed.
- `cscan-cert` runs `scripts/renew-cert.mjs` at log-in, every Monday at 04:17 (when the Mac wakes, if it slept then)
  and an hour after a run that failed. It asks Tailscale for the pair on stdout and writes `<host>.crt` and
  `<host>.key` into the repo root, the key readable by you alone: the Tailscale app from the App Store writes the files
  of a plain `tailscale cert` into its own container, which a process launchd starts may not be let into. A running
  `cscan-web` serves the renewed pair without a restart.

Logs are in `~/Library/Logs/cscan/` (`server.log`, `web.log`, `cert.log`). launchd does not rotate them.

**Settings.** The agents read `~/.config/cscan/env` alone. The repo's `.env`, which `npm run server` reads
(`--env-file-if-exists=.env`), does not reach them; only the app build reads its `VITE_` values, as any Vite build
does. So a setting this Mac keeps in `.env` (the model it has pulled, sign-in, `SESSION_SECRET`) must go into the env
file too. The installer names each one `.env` sets that the env file lacks or sets to another value, and prints no
value; it leaves out the `VITE_` names and the two dev-only switches above. To change a setting, edit
`~/.config/cscan/env`, then restart the agent that reads it:

```bash
launchctl kickstart -k gui/$(id -u)/com.companionintelligence.cscan-server   # the API: OLLAMA_MODEL, sign-in, data folders
launchctl kickstart -k gui/$(id -u)/com.companionintelligence.cscan-web      # the app: TAILSCALE_HOSTNAME, VITE_PORT, API_TARGET
```

```bash
launchctl print gui/$(id -u)/com.companionintelligence.cscan-server | grep -E 'state|last exit'
tail -f ~/Library/Logs/cscan/server.log ~/Library/Logs/cscan/web.log
launchctl kickstart gui/$(id -u)/com.companionintelligence.cscan-cert       # renew the certificate now
```

**Dev iteration on the same Mac**: the agents and `npm start` want the same ports. Run
`launchctl bootout gui/$(id -u)/com.companionintelligence.cscan-web`, and the same for `cscan-server`, before
`npm start`; `scripts/install-services.sh` loads them again. **Updating**: `git pull`, then `launchctl kickstart -k`
on `cscan-server` and `cscan-web` (which rebuilds the app). Re-run the installer after removing or moving the Node it
named.

Signed-in phones stay signed in across a restart here too: see **Signed-in phones stay signed in**, above.

Tests: `tests/unit/node/wp-launchd-services.test.ts` and `tests/unit/server/session_secret.test.ts`. The first checks
the templates; the installer in dry-run mode, and for real under a scratch HOME against stand-in `launchctl` and
`plutil` (the env file's mode and values, each agent's mode and text, the order it loads them in and its retries, the
uninstall, the `.env` names); the agents' steps, with stand-in programs; the certificate renewal, against a stand-in
`tailscale`; and the plists with plutil on a Mac. Nothing in them loads an agent: on the Mac itself, check that the
agents are back after a restart and a log-in, and that a phone signed in before it is still signed in
([DEVICE_TESTING.md](../testing/DEVICE_TESTING.md#server-restart-on-the-mac-launchagents)).

## The public site (scan.ci.computer)

`scan.ci.computer` is not this server. It is the static `vite build` output on the
Cloudflare Pages project `ci-spatial-scan` with nothing behind it. It only changes
when someone deploys it.

Before publishing, install Chromium and activate the CPU solver environment as described in
[Simulation](../SIMULATION.md#run-the-checks). The [release test](../../tests/unit/node/native_release.test.ts)
checks the prebuild hook. Run the deploy command only if the gated build succeeds.

```bash
npm run build:public-site && npx wrangler pages deploy dist --project-name=ci-spatial-scan --branch=main
```

After the simulation checks, `npm run build:public-site` runs `npm run build` and `scripts/public-site.mjs`. The script removes from `dist/` what the
apps leave out too: the test fixtures, the device-test screenshots and any model weights. A Scan server's own
`npm run build` keeps them, because device tests against it fetch `/test-fixtures/`. Until 2026-11-25 the site was
built with `npm run build` alone, and served both folders.

So the page runs there. Everything that needs the API server does not: sign-in,
saved projects, Companion Memory and the vision model. The first screen says so: No
server here, with one Start and no question about photos. Home's card and Settings
say it too, with How to set one up. A walk's scan stays on the phone. The app reads
this from the 404s: `/health` and `/projects` answer one and no Scan server has ever
answered that phone at this address (`siteHasNoServer` in `src/ui/ftue-status.ts`,
`serverProblem` in `src/project/server-problem.ts`). A server that has answered before
reads as one that isn't answering, because a Hub's proxy also says 404 while the app
restarts.

`public/404.html` is what makes Pages answer an unknown path with a 404. Without
that file Pages serves `index.html` with a 200 for every path it has no file for,
so `/projects`, `/authenticate/status` and the model files under `/models/` all
look like they exist.

`public/_redirects` gives Pages the one rewrite the API server's static handler
does: `/editor` serves the editor page. The start screen hides its editor card when
`/health` is a 404, so the rewrite only matters for someone opening `/editor` directly.

After a deploy, check all three:

```bash
curl -s https://scan.ci.computer/robots.txt | head -1          # User-agent: *
curl -s -o /dev/null -w '%{http_code}\n' https://scan.ci.computer/projects   # 404
curl -s -o /dev/null -w '%{http_code}\n' https://scan.ci.computer/editor     # 200
```

## GPU policy (2× 24GB example)

The system Ollama unit is pinned to GPU0 via
`/etc/systemd/system/ollama.service.d/zz-cscan-gpu.conf`
(`HIP_VISIBLE_DEVICES=0`, `OLLAMA_CONTEXT_LENGTH=16384`, `OLLAMA_KEEP_ALIVE=1h`)
— a ~19GB Q4 vision model + 16k KV cache fits in 24GB; 64k ctx would spill to
CPU. GPU1 stays free for LingBot-Map reconstruction jobs. Install candidates
with `npm run setup:models`, pick one with `npm run bench:models`
(precision/recall/latency on the generated CV corpus), and set `OLLAMA_MODEL`
accordingly.

## Switching the vision model

`OLLAMA_MODEL` in `~/.config/cscan/env` is the only place the model is named, and only `cscan-server` reads it:

```bash
ollama pull <tag>                                          # once per model
cp ~/.config/cscan/env ~/.config/cscan/env.bak-$(date +%Y%m%d)
sed -i 's/^OLLAMA_MODEL=.*/OLLAMA_MODEL=<tag>/' ~/.config/cscan/env
systemctl --user restart cscan-server
curl -s localhost:8000/health        # "model", "noThink" and "engineLoadState": "ready"
```

To go back, copy the backup over the env file and restart `cscan-server` again.

**Thinking models.** Some vision models reason before they answer, and their builds differ in how that is turned
off. At start-up the server sends a Qwen3 or Qwen4 model one short text request with `think: false`, which also
loads it. (Qwen4's 37 GB build can take longer to load than the request waits, 2 minutes; the server then keeps
`think: false` for it.) A build that answers without reasoning (qwen3.5) is then asked with `think: false`. A build
that reasons anyway (qwen3-vl on Ollama 0.40) is answered with its reasoning already closed. Every other model gets
`think: false`, as before. For Qwen4, `think: false` is its `off` level. `OLLAMA_NO_THINK=think-false` or `prefill` skips the check. The start-up log line and
`/health`'s `noThink` say which one is in use (`tests/unit/server/inference_ollama.test.ts`). A capture that comes back
empty with the warning "spent N tokens reasoning and gave no answer" means the build ignored the choice: set the other
one.

**Comparing models on a box.** `npm run bench:models` scores each model in `BENCH_MODELS` against a corpus
(`CV_CORPUS`: `real`, or a folder of `expected.json` plus images) through a throwaway server on this machine. It
reports precision, recall, warm and cold latency, how much of the model the GPU holds (the rest runs on the CPU,
and slowly) and how each was kept from reasoning. Ollama can be on another machine:

```bash
ssh -N -L 11435:localhost:11434 <gpu-box> &                 # Ollama's port on the box, here
OLLAMA_HOST=http://localhost:11435 BENCH_MODELS=qwen3-vl:4b,qwen3-vl:8b CV_CORPUS=test-data/<corpus> npm run bench:models
```

The run takes that Ollama's GPU while it lasts and evicts what it had loaded; at the end it loads those models
again. A corpus of frames from someone's home stays out of the repo: `test-data/*` is git-ignored apart from
`test-data/real/`, whose rules are in `test-data/real/README.md`.

### Tested models: an 8 GB GPU with Grounding DINO beside it

Measured on 2026-11-29 with `npm run bench:models` on a Hub node:
- **Hardware and Ollama:** RTX 3070 (8 GB) and Ollama 0.40.19 (`OLLAMA_NUM_PARALLEL=2`, `OLLAMA_KV_CACHE_TYPE=q8_0`,
  `OLLAMA_FLASH_ATTENTION=1`). The Grounding DINO service held about 1.9 GB of the GPU throughout.
- **Corpus:** 20 keyframes of one room from a Quest 3 scan (1280 × 1280, the app's own upload size), with 224 objects
  drawn by hand from the images before any model saw them. The boxes are a draft that no second person has checked, and
  the frames are not in the repo.
- **What is measured:** each capture asks for up to 8 objects with their attributes. "Boxes" counts a box that overlaps
  a drawn one by IoU 0.5 or more; "named" ignores boxes and counts whether the objects in the frame were named. Latency
  is per capture, through the server.
- **Run-to-run variation:** the two 4B Qwen models were run more than once. The cold column gives the range. Box
  precision for `qwen3-vl:4b` ranged from 25% to 30% over three runs.

| Model | Reasoning off by | Boxes (precision / recall) | Named (precision / recall) | Warm | Cold | GPU |
|---|---|---|---|---|---|---|
| `qwen3.5:4b` | `think-false` | 76% / 55% | 82% / 59% | 10.2 s | 12–17 s | 3.4 GB, all on the GPU |
| `qwen3-vl:4b` | `prefill` | 26% / 15% | 78% / 45% | 10.4 s | 12–15 s | 4.3 GB, all on the GPU |
| `gemma3:4b` | `think-false` | 5% / 4% | 62% / 44% | 9.6 s | 13.9 s | 2.9 GB, all on the GPU |
| `qwen3-vl:8b` | `prefill` | over the 55 s limit | — | 88 s | 129 s | 4.0 of 7.1 GB (57%) |
| `qwen3.5:9b` | `think-false` | over the 55 s limit | — | 90 s | 101 s | 4.2 of 6.5 GB (64%) |

- **`qwen3.5:4b`:** it places objects best on Quest frames, at the same speed as `qwen3-vl:4b`. It needs this server's
  thinking check: it reasons through the pre-closed turn that Qwen3 models were all asked with before, and times out.
- **`qwen3-vl:4b`:** it names objects almost as well, but about a quarter of its boxes land on their object, against
  three quarters for `qwen3.5:4b`. Tags are pinned at a box's centre, so its tags land off their objects. In each
  run two of its 20 replies gave no box the server could use. One of them, reproduced, held nine numbers per box.
- **`gemma3:4b`:** its boxes are generic and it names things that are not there. Until 2026-12-16 the server read the boxes a
  Gemma model writes in its own format x first, though that format is y first, so its box figures here may be too low. They
  have not been measured again.
- **The 8–9B models:** they need about 6.5–7 GB and get 4 GB beside Grounding DINO. Ollama runs the rest on the CPU,
  and a capture takes about 1.5 minutes: past the server's 55 s limit (`OLLAMA_TIMEOUT_MS`), so their times were taken
  straight from Ollama with the same request. On this GPU they would need the Grounding DINO service stopped, and the
  Quest app's Grounding DINO tagging option (`POST /detect`) uses it.

## Splat training (Brush)

The `splat-train` world job trains a Gaussian splat from a scan's keyframe
session using [Brush](https://github.com/ArthurBrussee/brush). Full details in
[../pipelines/splat-train.md](../pipelines/splat-train.md); the deploy-relevant bits:

- **Binary**: build Brush once and point `BRUSH_BIN` at the `brush-cli`
  release binary (default `~/brush/target/release/brush-cli`). If the
  binary is missing the job records a `skipped` manifest with a remediation
  hint — the server never crashes.
- **GPU pin**: Brush uses `wgpu-native`, **not** HIP, so it is pinned with
  `BRUSH_DEVICE=DiscreteGpu(1)` on multi-GPU hosts only (the CUBECL/wgpu adapter selector) rather than
  `HIP_VISIBLE_DEVICES`. This targets the non-Ollama 7900 XTX and avoids the
  `llvmpipe` software adapter. Because Ollama is on GPU0 and LingBot-Map also
  uses GPU1, do not run a splat-train and a LingBot-Map job concurrently on a
  2-GPU box.
- **Knobs**: `BRUSH_TRAIN_ITERS` (default 15000), `BRUSH_SH_DEGREE` (2),
  `BRUSH_MAX_RES` (1280). A 15k-iter run is minutes-to-tens-of-minutes
  depending on frame count and resolution.
- **Artifacts** land in `SCANS_DIR` next to the scan: `<base>.splat.ply` (+ an
  optional `<base>.compressed.ply`) and `<base>.splat-train.manifest.json`,
  served through the gated `/scans/…` allowlist and auto-loaded by the viewer's
  Trained-Splat layer.

## Troubleshooting

- **Phone gets cert warning** → no cert for the hostname the QR points at, so
  Vite serves a self-signed one: `systemctl --user start cscan-cert`, or
  `tailscale cert <host>` from the repo root. On a Mac: `launchctl kickstart
  gui/$(id -u)/com.companionintelligence.cscan-cert`, or
  `TAILSCALE_HOSTNAME=<host> node scripts/renew-cert.mjs` from the repo root
  (the App Store Tailscale writes a plain `tailscale cert` into its own
  container). A running cscan-web serves the new cert within seconds, without
  a restart (`tests/unit/node/wp-tailscale-cert.test.ts`).
- **cscan-web will not start, and its journal says no HTTPS certificate is fit
  to serve** → the cert expired, or its key does not match
  (`npm run device:preflight` names the file). A unit installed from #350 on
  checks the cert before it builds (`scripts/check-cert.mjs`), and after five
  refused starts in a minute it stays failed. `systemctl --user start
  cscan-cert` renews the cert and starts the failed unit again; the weekly
  timer does the same (`tests/unit/node/wp-tailscale-cert.test.ts`). An older
  unit rebuilds the app before every refused start and keeps retrying until
  the cert is renewed: re-run the installer (see **A box whose units predate
  the certificate check**, above). On a Mac, `~/Library/Logs/cscan/web.log`
  says so, and launchd tries cscan-web again every 30 s: `launchctl kickstart
  gui/$(id -u)/com.companionintelligence.cscan-cert` renews the cert, and
  `cert.log` says how that went (`tests/unit/node/wp-launchd-services.test.ts`).
- **cscan-web's journal says the cert ends soon, or has expired** → a running
  unit says so when its cert enters its last 30 days, and again when it
  expires. `systemctl --user start cscan-cert` renews it, and the running unit
  serves the renewed cert without a restart
  (`tests/unit/node/wp-tailscale-cert.test.ts`). On a Mac it says so in
  `~/Library/Logs/cscan/web.log`, and `launchctl kickstart
  gui/$(id -u)/com.companionintelligence.cscan-cert` renews it.
- **`/health` shows `engineLoadState: failed`** → Ollama down or model missing:
  `journalctl -u ollama -n 50`; `ollama list`.
- **ollama.service restart-loops with `bind: address already in use`** → a
  stray user-level `ollama serve` owns :11434 → `sudo scripts/fix-ollama.sh`.
- **Units dead after reboot** → lingering off: `sudo loginctl enable-linger $USER`.
- **203/EXEC on unit start** → npm/node moved (asdf/nvm switch): rerun
  `scripts/install-services.sh` to re-resolve absolute paths.
