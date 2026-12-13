# Testing the agent MCP endpoint with a scene and with Hermes and OpenClaw

Asks the Scan server's agent MCP endpoint (`POST /api/mcp`, [`docs/operations/AGENT_MCP.md`](../../docs/operations/AGENT_MCP.md))
questions about a made-up Place, checks every answer against what the scene holds, and points Hermes and OpenClaw at
the same server. Everything is local and made up: the server runs in the server-core test harness (cleared environment,
temp data folders, mock inference, a fake host name), so no real scan is read and no other host is contacted.

| File | What it does |
| --- | --- |
| `scene.ts` | "Example Flat": three rooms, five walks (1 and 20 November), the ground truth the answers are checked against |
| `serve.ts` | Boots the real server on the scene with `AGENT_MCP=1`, mints an agent key each for the check script, Hermes and OpenClaw (and one it revokes), writes `connection.json` and each agent's setup, and stays up |
| `ask.ts` | 14 questions an agent would ask, each against the tool that answers it, then protocol, privacy and access checks. `--list` prints the questions with the answer a correct agent gives |

## Run it

Node 26.13.1; nothing is installed.

```sh
OUT=$TMPDIR/agent-mcp-scene
node scripts/agent-mcp-check/serve.ts $OUT            # for a client on this machine (127.0.0.1)
node scripts/agent-mcp-check/ask.ts $OUT              # exit 0 when every check passes; writes ask-report.md
```

For an agent in a container (Docker Desktop), name the host it reaches the server by and fix the port. The server
answers only the host names it knows (a guard against DNS rebinding, `server/host_check.ts`), so `serve.ts` sets
`ALLOWED_ORIGIN_PREFIX` to that origin; without it the agent gets `421 misdirected-host`:

```sh
SCENE_PORT=18480 SCENE_AGENT_HOST=host.docker.internal node scripts/agent-mcp-check/serve.ts $OUT
```

The server still listens on 127.0.0.1 only; Docker Desktop reaches it from the container. Other settings: `SCENE_LISTEN_HOST`
(for a Linux host: `0.0.0.0`), `SCENE_VALUES=1` (`AGENT_MCP_VALUES=1`, to test that path).

## Hermes (the CI-Hermes image, Hermes Agent v1.0.0)

The `hermes` on this Mac's PATH is a shim with no dependency environment (`hermes pm repair` would change that install), so use
the image. `HERMES_HOME` is a scratch folder holding the generated `config.yaml`:

```sh
H=$TMPDIR/hermes-home; mkdir -p $H && cp $OUT/hermes-setup.yaml $H/config.yaml
docker run --rm --init -e HERMES_HOME=/opt/data -v $H:/opt/data --entrypoint hermes ci-hermes:v1.0.0-local mcp test companion_scan
```

Its tools are named `mcp__companion_scan__<tool>` (double underscores; a hyphen in the server name becomes `_`).

## OpenClaw (the CI-OpenClaw image, OpenClaw 2026.12.6)

`openclaw.json` holds `Bearer ${COMPANION_SCAN_KEY}`; the key goes in OpenClaw's `.env`, as in a real install. `HOME=/data` is a scratch folder:

```sh
O=$TMPDIR/openclaw-home; mkdir -p $O/.openclaw && cp $OUT/openclaw-setup.json $O/.openclaw/openclaw.json
node -e "console.log('COMPANION_SCAN_KEY='+require('$OUT/connection.json').keys.openclaw)" > $O/.openclaw/.env
docker run --rm --init -e HOME=/data -v $O:/data --entrypoint openclaw <ci-openclaw image> config validate --json
docker run --rm --init -e HOME=/data -v $O:/data --entrypoint openclaw <ci-openclaw image> mcp probe companion-scan
```

Its tools are named `companion-scan__<tool>`. They are hidden in OpenClaw's `minimal` tool profile and shown in `coding` and `messaging`.

## What was run (13 December 2026)

| | Result |
| --- | --- |
| `ask.ts` against the real server | 33 of 33: 14 questions, protocol, privacy and access |
| Hermes v1.0.0 `mcp test` | connected in 1.3 s, 11 tools |
| OpenClaw 2026.12.6 `config validate`, `mcp probe` | valid; 11 tools |
| Either agent with a wrong key | HTTP 401, said so |

## Not run: an agent answering the questions with a model

`hermes mcp test` and `openclaw mcp probe` run each agent's own MCP client but no model. To have an agent answer
`ask.ts --list`'s questions, each needs a model. Whatever a tool answers goes to that model's provider (the doc's "What an
agent's model can see"); this scene is made up, so a hosted model would see nothing real, but a local one keeps it all here.

- Hermes needs a context window of at least 64K (`model.provider: custom`, `base_url: http://host.docker.internal:11434/v1`, `context_length: 64000` for Ollama).
- OpenClaw's own Ollama support defaults to `http://host.docker.internal:11434` (`OLLAMA_HOST`, `DEFAULT_MODEL`); `openclaw agent --session-id X --message-file Q.txt --json` runs one turn.
