# Scan contract fixtures

The calls a phone makes to the Scan server for one scan, written down as data that both sides test against. The server
side is `tests/unit/server/scan_contract.test.ts`, which makes every call here against a spawned server with the mock
engine, as part of `npm run test:server`. The client side is companion-unity's capture and perception tests, which read a
copy of this folder (`Packages/com.companionintelligence.capture/Tests/Fixtures~/scan-contract`) and build each request
with the app's own code. Its `tools/sync-scan-contract.sh <Companion-Scan checkout>` makes the copy.

Contract version: 1

## Check one upload

Run `node --test tests/unit/server/scan_contract.test.ts` from the repository root for [the wire contract](../../unit/server/scan_contract.test.ts). For a capture interrupted before save, follow up with [upload replay](../../unit/server/scan_upload_replay.test.ts) and [server restart](../../unit/server/scan_upload_restart.test.ts).

Questions asked during the walk use a separate [conversation contract](../../unit/server/scene_agent_conversation.test.ts). Keep these fixtures focused on the capture calls so each client can replay them independently.

## Files

- `limits.json`: the size caps, the keyframe index range, the /infer waits, the upload key and the scene sources
- `health.json`: `GET /health`
- `authenticate-status.json`: `GET /authenticate/status`
- `authenticate-whoami.json`: `GET /authenticate/whoami`
- `session-create.json`: `POST /sessions`
- `keyframe-upload.json`: `POST /sessions/:id/keyframes`
- `keyframe-meta.json`: the `meta` part of a keyframe upload
- `scan-upload.json`: `POST /upload-scan`
- `scan-sidecar.json`: the `metadata` part of a scan upload
- `session-finalize.json`: `POST /sessions/:id/finalize`
- `session-read.json`: `GET /sessions/:id`
- `keyframe-image.json`: `GET /sessions/:id/keyframes/kf-NNNNN.jpg`
- `infer.json`: `POST /infer`
- `withdrawal.json`: `DELETE /scans/:filename` and `DELETE /sessions/:id`

## How a file reads

Every JSON file has `version`, which is the contract version above. A call's file has `call`, `request` and `reply`.

- `request.body` is `none`, `json` or `form`. A `json` body goes with `Content-Type: application/json` (any charset), as
  the file's `request.headers` says: the server answers 415 to a body that is not blank and is sent as anything else, and
  a blank one needs no header. A form lists its `parts`: a `file` part with its content type and file
  name, or a `json` part whose fields are in the file `shape` names. `request.signIn` says what the server asks for when
  sign-in is on: `never` (open), `guarded` (a Companion session, or 401) or `self` (the route checks the token itself).
  `request.query` names the query parameters a client may add, each with the value it sends.
- `reply.status` lists the statuses that mean success. `withdrawal.json` lists 404 too: a deletion that finds nothing
  has nothing left to delete. Its `reply.pending` lists the statuses that mean the server has taken the request on and
  finishes it later: the client asks again until the answer is one in `reply.status`. Its `reply.restored` lists the
  status of a scan delete that deleted nothing because it put back the copy an upload replaced a few minutes before
  (the Quest app takes back a resave that way, `server/world/scan_replace.ts`): the scan is not gone, so a withdrawal
  asks again, as for any answer outside `reply.status`, and asked again the scan is deleted
  (`tests/unit/server/scan_contract.test.ts`, `tests/unit/server/scan_resave_route.test.ts`).
- `fields` maps a path to its JSON types. A path is the member names joined by `.`, with `[]` for the elements of an
  array (`detections[].worldPos.x`). The types are `string`, `integer`, `number`, `boolean`, `object`, `array` and
  `null`, joined by `|`. A trailing `?` means the field may be left out. A field inside an optional object is required
  whenever that object is there. An object or array with no paths listed under it is not looked into.
- `values` lists the only values a field may take, where the server reads it against a list.
- `example` is one document that fits `fields`.

A request's fields are all the fields a client may send: the client's tests fail on a field that is not listed. A reply's
fields are the ones the clients read: the server may send more.

## Changing the contract

1. Change the file here. Raise the version when a field is renamed, removed, retyped, or becomes required, and add the
   new file to the list above.
2. `node --test tests/unit/server/scan_contract.test.ts` checks the server against it.
3. In companion-unity, `tools/sync-scan-contract.sh <this checkout>` copies the folder and prints what changed. Its
   capture and perception tests then check the app against it.

With `COMPANION_UNITY_DIR` set to a companion-unity checkout, the server test also checks that the copy there is the same,
byte for byte. companion-unity's .NET test runners do the same the other way with `COMPANION_SCAN_DIR`.
