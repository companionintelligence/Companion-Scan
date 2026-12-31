# A Scan server using a Companion Hub's pool

A Scan server on your own machine can ask a Companion Hub of your organization to find the objects in its captures. You
sign in once with your Companion Account and pick the Hub. Any member of the Hub's organization can do this.

A Scan installed on a Hub from the Companion App Store needs none of it: it already uses that Hub
([COMPANION_HUB.md](COMPANION_HUB.md)).

## What you need

- A Companion Account with a verified email address, in the organization the Hub is paired to.
- A Hub new enough to offer organization access, with it left on and a vision model installed (`qwen3-vl:4b`, for
  one). `connect` refuses an older Hub: see [An older Hub](#an-older-hub).
- The Hub reachable from the Scan server at its public address or over your tailnet (`--url` names another address).

## Connect

```sh
npm run hub -- connect
```

1. The command shows a Portal address and a code. Open the address in any browser, sign in and check the code.
2. It lists the Hubs of your organizations. With one Hub there is nothing to choose.
3. It checks that the Hub at that address reports the id of the Hub you picked, and trades a short-lived token from
   Portal for an API key of that Hub. The key opens the Hub's inference pool and nothing else, and lasts 180 days.
4. It takes a vision model the pool lists, sends it one small test picture, and saves the link.

Then restart the Scan server. A server that is running reads the link only when it starts, so it keeps using the
earlier link, or the earlier key if you connected again, until it is restarted. Its log names the Hub and the model,
and `/health` reports the model in use.

| Option | What it does |
|---|---|
| `--hub <name or id>` | Picks the Hub without asking. |
| `--url <address>` | Uses this address of the Hub, for the key and for the captures, instead of the ones Portal lists. |
| `--portal <address>` | Signs in to another Portal. Without it, `CI_PORTAL_URL`, else `https://hub.ci.computer`. |
| `--model <name>` | Takes this model of the pool instead of choosing one. |

Every address must be `https` (plain `http` only to the same machine), and no redirect is followed. An address
whose certificate is expired, made for another name, or from an authority this machine does not trust is told as a
certificate problem, with nothing sent to it; fix the certificate, the address or this machine's trusted authorities.
There is no way to skip the check.

Which model it takes: the default (`qwen3-vl:4b`) when the pool lists it; else a Qwen4 build (`qwen4:35b-a3b-q4_K_M`
and its other builds, 37 GB) when it lists one; else the best of the vision models it does list. `--model` takes any
vision model of the pool. A model of 20 GB or more is given 5 minutes for the test picture, since it may have to load
first.

`npm run hub -- status` shows the link and asks whether the pool still answers. `npm run hub -- disconnect` gives the key
back to the Hub and removes the link; restart the server after it.

## Where the captures go

By default each capture photo and each close-up sent for description goes to the Hub you picked. The Hub
may run the request on another Hub of its pool.

The command asks for the key at the Hub's public address, or at its tailnet address when the public one does not answer
as that Hub. Camera frames go to the tailnet address when that answers from this machine as the same Hub, so the
pictures stay on your tailnet. Otherwise they go to the public address, and the command says that they will cross the
internet. With `--url`, both the key and the captures use the address you give.

## Faster feedback while walking

Use these optional Scan **server** settings for a phone or WebXR client using server recognition. Restart the
server and reopen the client after changing them. The client reads the capabilities once per server per page.
[Queue tests](../../tests/unit/node/photo-recognition.test.ts) and [capture and save tests](../../tests/mock-native-ar.spec.ts)
cover the client behavior.

- For quick hints, set `SCAN_PREVIEW=nanodet`. This sends a second copy of the latest captured photo to the **same
  Scan server**. Its CPU runs the bundled Quest detector locally. This request does not go to either Hub. The hint
  expires, contributes nothing to the saved scene and may disagree with the detailed result. The native Quest app
  already runs its own preview locally. For an unpackaged server, keep the model and license under
  `meta/app/src/main/assets` or set `SCAN_NANODET_PATH` to a copy of that exact ONNX file. A missing or invalid
  model leaves previews off. See [detector tests](../../tests/unit/server/nanodet.test.ts) and
  [preview tests](../../tests/unit/node/preview.test.ts).
  The client uses [ByteTrack](https://github.com/FoundationVision/ByteTrack)-style two-pass matching on adjacent
  photos. A box scoring at least 0.45 can start an image track. A lower score above 0.38 can bridge one dip
  for a matching class away from frame edges. The client requires a current box and resets after a four-second
  gap, a changed camera or a tracking discontinuity. It keeps no 3D identity and does no motion prediction.
  Only previews requesting `tracking=two-pass` receive weak candidates.
  [Association tests](../../tests/unit/node/preview-tracker.test.ts) and [route tests](../../tests/unit/server/recognition_pool.test.ts)
  cover these limits.
- For a single Hub with several workers offering the **same** vision model, set `SCAN_INFERENCE_CONCURRENCY` to
  the number of overlapping photos to allow, from 2 to 8. Invalid or unset values keep one request at a time
  per client. The server enforces the opted-in limit across clients. Compact and on-device inference stay serial.
  Verify the serving nodes in `cihub pool log` during a burst of public test images. The number of connected peers
  alone does not establish capacity. Several photos can finish together. An individual photo still runs on one worker.
- To **also** allow a second Hub and its paired workers to receive images, first obtain permission to share room
  photos with those machines. Only use a Hub configured for trusted local inference. Create a dedicated
  inference-scoped key there. Store it on the Scan server in a private, owner-readable file outside the web root
  (mode 0600). Keep the original Hub link. For example, to use one primary and up to three additional slots, set

```dotenv
SCAN_PREVIEW=nanodet
SCAN_INFERENCE_CONCURRENCY=4
SCAN_BURST_HUB_URL=https://additional-hub.example/api/inference/pool
SCAN_BURST_KEY_FILE=/run/secrets/scan-inference
SCAN_BURST_MODEL=gemma4:e4b
SCAN_BURST_MAX_EDGE=960
```

On a Windows server the key file's access list may name only the account that runs Scan, `SYSTEM` and
`Administrators`, and one of these must own the file. Any other file is refused: the log says so, and photos stay on the
primary Hub. A file in that account's own user folder is normally private already. For a file elsewhere, run both lines
in PowerShell as that account, with the file's own path. The first takes away the rights given on the file itself, the
second those that come from its folder ([access tests](../../tests/unit/server/private_file.test.ts)):

```powershell
icacls C:\scan\scan-inference /reset
icacls C:\scan\scan-inference /inheritance:r /grant:r "${env:USERDOMAIN}\${env:USERNAME}:F"
```

The optional `SCAN_BURST_MAX_EDGE` limits the longest side of a recognition copy sent to the extra Hub, in pixels
(640–2048). Omit it to keep full resolution. Smaller copies can miss small objects. The saved photo, reconstruction
inputs and close-up descriptions keep their original resolution. Quick hints use the scanner’s 0.45 confidence floor.

When the primary is free it handles the next photo. While it is busy, overlapping photos can go to the second Hub.
Close-up descriptions stay on the primary. Use the same tested model on both Hubs for consistent labels when possible.
The extra Hub must list the exact configured tag. A failed probe leaves the primary in service. A quick inference
failure retries on the primary. A late failure is surfaced so a second full generation cannot exceed the request
deadline. The extra Hub is eligible to probe again after 30 seconds. See [routing tests](../../tests/unit/server/recognition_pool.test.ts).

Verify `inferenceConcurrency` and, when enabled, `inferencePreview` on the signed-in
`GET /capabilities?versions=0` response. Phone photo capture waits for results from each photo, including those that finish
out of order. Keep the app open until saving finishes. To disable the second destination, remove its settings,
reset the slot count to one and restart. Revoke that key on the second Hub separately. Disconnecting the primary
Hub link does not revoke a manually provisioned key.

## Quest keyframe recognition after Save

Use `SCAN_QUEST_ENRICH=1` only when everyone using this Scan server has authorized the configured Ollama Hub
and its paired workers to process their room photos. If the extra Hub is enabled, this includes that Hub and its
workers. This is a server-wide setting. Keep it off on a shared install without that permission.

- Open a fresh walk after enabling the setting. The Quest client identifies itself when it registers the walk.
  Save returns with the headset's tags while recognition continues. A walk opened before opt-in stays excluded.
- `SCAN_QUEST_ENRICH_MAX_FRAMES` sets the number of unique JPEGs per walk, evenly sampled in camera order.
  The default is 32. Valid values are 1 through 2000. Each recognition copy is re-encoded without EXIF at
  up to 960 pixels on the longest edge. The original image and capture log remain available for reconstruction.
- `SCAN_QUEST_BURST_MAX_EDGE=768` optionally reduces saved Quest copies sent to the second Hub.
  Use a whole number of pixels from 640 through 2048. The lowest of this limit, `SCAN_BURST_MAX_EDGE`
  and the existing 960-pixel Quest copy limit applies. Unset or invalid values keep the existing limits.
  Phone requests, the primary Hub and reconstruction inputs are unaffected. Compare box placement and
  small-object recall with your model before changing the limit.
- With six total slots, at most four background images run at a time. Four to eight slots reserve two slots
  for live requests. Two or three reserve one. A live request uses its reserved slot first. With six slots
  and two live requests, four saved frames can still run. A third live request reduces that to three.
  A serial engine starts a background request only when idle.
- Active walks take turns as slots open. Each image's result is saved as soon as it arrives. If one worker
  is slow, the others keep processing photos. After a restart, only images missing from the checkpoint need
  another request. See the [delayed image and restart tests](../../tests/unit/server/quest_enrichment.test.ts).
- Poll `GET /sessions/:id` for `questEnrichment` counts and `frameTags`. Compare `processed`, `failed` and
  `total` to see whether the sample completed. A completed request can return no additional labels.
  Native boxes keep their order and class IDs. Each image can hold up to eight boxes. The Hub can add
  [approved room labels](../../src/shared/quest-frame-tags.ts), such as cabinet, counter, range hood and shelf.
  People and free text are excluded. These are observations in the photo without a measured position in the room.
- If the Hub was unavailable and the result is `partial`, save the same walk again after recovery.
  Failed images get another attempt. Successful results stay cached, including images with no labels.
  A clipped or malformed response counts as a failure. It does not trigger immediate retransmission to
  the other Hub. If replies are repeatedly clipped, check `OLLAMA_NUM_PREDICT` on the Scan server.
  This output limit applies to both Hubs. See the [response tests](../../tests/unit/server/quest_detection.test.ts).
- A restart with enrichment enabled resumes pending work from the private session folder. To suspend this
  processing, unset `SCAN_QUEST_ENRICH` and restart. A request already sent to a Hub cannot be recalled.
  Deleting a walk removes its queue and drops late results.

See the [signed-in Quest route tests](../../tests/unit/server/quest_enrichment.test.ts) and
[pool capacity tests](../../tests/unit/server/recognition_pool.test.ts).

## What is kept

The link is `WORLDS_DIR/.hub-link`, readable by its owner alone: the pool's address, the key and the model. No Portal
token is written anywhere. The server reads the file at start and uses it as `OLLAMA_HOST`, `OLLAMA_API_KEY` and
`OLLAMA_MODEL`, over the values in its environment. It leaves the file alone when `HUB_DEVICE_ID` is set (the server
runs on a Hub), when `INFERENCE_MODE` is not `ollama`, and with `SCAN_HUB_LINK=0`.

The Hub knows the key by the name `Scan on <machine>`, so connecting again from the same machine replaces it. A Scan
server whose worlds folder is not the default `./worlds` (a `WORLDS_DIR` of its own) adds a short label made from that
folder, `Scan on <machine> (a1b2c3)`, so two Scan servers on one machine do not replace each other's key. The Hub
deletes it when you leave the organization. Connect again when it expires.

## Where to run the command

Run it as the user the server runs as, so that both read the same worlds folder. It reads `.env`, as `npm run server`
does.

- **systemd or launchd services** ([DEPLOY.md](DEPLOY.md)) read `~/.config/cscan/env`, which the command does not. If
  that file sets `WORLDS_DIR`, give the command the same one: `WORLDS_DIR=<that folder> npm run hub -- connect`. Before
  the server starts, the units wait up to 60 seconds for that file's `OLLAMA_HOST`, then start it anyway.
- **Docker:** `docker exec -it <container> node server/hub_link.ts connect`, then restart the container. The link is in
  the worlds volume. A container that cannot reach your tailnet uses the Hub's public address.

## An older Hub

`connect` refuses a Hub from before organization access. Update it, or use a key you make yourself:

1. On the Hub, make an API key with the `inference` scope: `cihub api-key create --name scan --scope inference`.
2. Set these for the Scan server, and restart it:

```sh
OLLAMA_HOST=https://<hub address>/api/inference/pool
OLLAMA_API_KEY=<the key>
OLLAMA_MODEL=<a vision model the pool lists>
```

Without `SCAN_HUB_LINK=0`, a saved link stands over these.

## When it stops working

- `status` says the pool refuses the key, or captures answer `model-failed`: the key has expired or been deleted, or you
  are no longer in the organization. Run `connect` again and restart the server.
- The server started while the Hub was off: the next capture tries again, no sooner than 10 seconds after the last
  failure.
