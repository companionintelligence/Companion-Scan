# 0019. A scan stays on the device until the server holds it

- **Status:** Accepted. Device checks pending (marked [VERIFY] in the PR).
- **Date:** 2026-12-13
- **Related issue:** none

## Context

A scan reached the Scan server in one upload from the page. When that upload could not be sent, the scan survived only
where a service worker could queue it (`public/sw.js`). The worker's queue holds 24 writes and drops the oldest when it
is full, and deletes a write after five failed replays, so a scan could be lost while the person was told it was saved.
A native shell has no worker, so there the GLB existed only in memory until the upload succeeded. The worker's queue is
built for small writes that supersede each other. A walk's GLB can be 290 MB, and `src/capture/clip-upload.ts` already
records why a large body does not go through that queue: it is held on the device and sent again from there.

## Decision

- We will write a captured scan's bytes to IndexedDB (`companion-scan-outbox`) before anything is sent, and send each
  scan until the server holds it. The outbox is opened by the writer page only, and only where there is a Scan server
  (`src/capture/scan-outbox.ts`, the state machine and the queue; `src/capture/scan-outbox-page.ts`, the store and the
  upload). It follows the Place-frame outbox in `src/project/frame-sync.ts`: the row is the one queue.
- Each try names its upload with `Idempotency-Key`, `<session or no-session>:<row id>`, fixed when the scan is captured.
  The server answers a repeat with the first reply, while the key and the bytes match, for 15 minutes
  (`server/scan_upload_replay.ts`). One that comes without the photos of the objects is a repeat too.
- The small photo of each object in a scan belongs to the run of the app that took it (`src/shared/app-launch.ts`, added
  2026-12-30), as a kept camera frame does. A later run deletes the photos from what waits as it opens
  (`forgetOutboxPictures`) and sends the scan without them. A row an older build wrote names no run, and counts as an
  earlier one's.
- A try that breaks off, or gets a 5xx, a 408 or a 429, is counted when the server was there for it. It is tried again
  after a wait that starts at 15 s and doubles to 30 min. Twenty-four counted failures mark the scan failed.
- With the server away the scan waits, as it does with no connection (added 2026-12-17). That is not counted and has no wait
  of its own, so the scan goes as soon as the server is back. The outbox asks `GET /health` whether the server is there
  before each try and gives it 5 s. Before this, a phone with a VPN up counted every
  try it made with Wi-Fi and data off, since `navigator.onLine` stays true there: a scan could wait half an hour after the
  server was back and was given up after about eight and a half hours.
- A 401 or 403 means the server wants a sign-in: the scan waits for the person, is not counted, is tried again every 15
  minutes and is tried at once when the person comes back from signing in (`RETRY_HELD_EVENT`). That is the page queue's
  rule for its own held uploads (`src/page-upload-queue.ts`), so one upload is held the same way wherever it is kept. Any
  other refusal marks it failed at once. The outbox deletes no scan the server refused, but for the one below: the person retries it or
  deletes it in "Scans on this phone".
- Deleting what this phone sent, with the scans made from it, also deletes the scans of those walks that still wait here
  (`discardSessions`, added 2026-12-30). The server refuses one that reaches it later (`server/withdrawn_sessions.ts`),
  and its answer (410, `withdrawn`) makes the phone delete that copy too. A second tab, which has no outbox, tells the first.
- A refused scan ends the walk as `held`, not `queued`. The walk is safe on the phone and the next scan may begin, but the
  person is told the server did not take it, and that a retry or a delete is theirs to make (`src/ar/reanchor-host.ts`).
- "Scans on this phone" lists every scan the outbox holds with its state: local, queued, uploading, on the server, or not
  sent with the reason. Retry, or Send now, and Delete are offered on each scan the server does not hold. The button shows
  only while a scan waits, so a phone with nothing waiting looks as it did.
- A same-origin page with a worker sends the upload with `X-Companion-No-Queue: 1`, so the worker keeps no second copy.
  A native shell sends through the fetch from before the page queue, so the page queue keeps none either.
- A newer autosave of a walk replaces every older autosave of that walk the server does not hold, waiting or refused, but
  never one being sent. A manual export is never replaced.
- Before Apple's RoomPlan screen opens, the finished walk is written here and held (added 2026-12-30). The app can end on that
  screen, and the walk's 3D points, camera path and planes were only in memory until then. The page that holds it does not
  send it: the save that follows carries the room and takes its place in one transaction. If the page ends first, the next
  one sends the held walk, without the room, as it sends any other (`tests/unit/node/scan_outbox.test.ts`,
  `tests/unit/node/scan_outbox_page.test.ts`). A walk saved with Room outline on is therefore written twice.
- Once the server holds a finished walk, the phone also deletes its own record of that walk, its things and photos in
  `ci-xr-scan` (`src/capture/walk-records.ts`, added 2026-12-15). The save that ends a walk marks its row with the record
  and the AR run. The record goes when every such row of it is on the server and no thing or photo in it is from another
  run. Delete in "Scans on this phone" takes the record too. A walk that was only autosaved, never saved or saved by a
  build that marked no rows stays.
- A scan saved into a room its place doesn't have yet carries the room in its row (`newRoom`, added 2026-12-16,
  `src/project/new-room.ts`). Just before the first send the outbox adds the room to the place under the id the phone gave
  it. The sidecar then names the room the place answered with. No answer in 10 s, or a 401, leaves the scan waiting with
  its room. A place that takes no room gets the scan without one, so a room never keeps a scan off the server. Before
  this, the room was written before the export: offline its name was lost and a server that didn't answer kept the walk in
  memory for about 50 s.
- The server admits the `Idempotency-Key` header across origins, because a native shell's upload is cross-origin.
- A phone app with no Scan server (the store reviewer's build) opens no outbox, and keeps its model on the phone as it
  did. Connecting the first server opens it without loading the page again, so the first walk after that is kept too.
  The page asks the browser to keep its storage when it keeps its first scan, not when it opens.

## Consequences

- A scan captured with no connection is kept on the phone and listed with its state. The app deletes no scan the server has
  not taken unless the person asks. Its photos of the objects go when the app is next opened.
- The phone holds a scan's bytes until the server has them. A synced scan keeps only its row, and the last 20 rows are kept.
- Every export writes its GLB to IndexedDB before it is sent, autosaves included, so while the phone is online a long walk
  writes its GLB once more on each autosave. A save also waits for the one upload in progress, which may be an earlier
  scan's, for up to the 30-minute upload timeout. The person can end without saving, as before. [VERIFY] the write time,
  memory and battery of this on a phone for a long walk.
- A GLB above the contract's 290 MB client cap (`tests/fixtures/scan-contract/limits.json`) is refused without a send, and
  kept as failed until it is deleted. The legacy path sent such a file and let the server answer, so a GLB between 290 and
  300 MB is refused where it used to be sent. [VERIFY] whether any walk is that size.
- The outbox sends to the Scan server the phone is set to when a scan is sent, not to the one it was captured for. [VERIFY]
  how often the server changes with a scan waiting.
- Keyframes are not made durable here. When this was decided the streamer did not open a session offline, so the frames of an
  offline walk were not captured at all. Since 2026-12-30 they are, where a yes for that server is on record: the walk names its
  own session, its frames wait in the held-frame store, and `POST /sessions` opens the session under that name once the server
  answers (`tests/unit/node/wp-held-frames.test.ts`, `tests/unit/server/keyframe_routes.test.ts`). They are still not durable
  as a scan is: that store sends only during the run of the app they were taken in, and deletes what is left at the next.
- The outbox sends while the scanner page is open: on load, on `online`, when the page is shown again, when the person
  comes back from a sign-in and every 15 s (every minute before 2026-12-17). The 15 s pass asks for `/health` only while a
  scan is due. It does not run while the app is closed. [VERIFY] whether a native shell resumes it on foreground.
- A scan held for a sign-in ends the walk as queued, and the person is told it is sent after they sign in, as the page
  queue's held uploads are. The page queue's banner for held uploads does not list the scans the outbox holds: they show
  in "Scans on this phone" instead.
- The server's replay is held in memory for 15 minutes. A lost reply followed by a retry after that window, or after a
  server restart, stores the scan a second time. Closing that gap needs a durable key on the server, which this change
  does not add.
- The worker's queue and the page queue keep every other queued write, and every scan queued before this change. Their
  rules are unchanged.

Revisit this decision if keyframes must survive being offline, if the server's replay must outlive a restart, or if a
phone's storage proves too small for a walk's bytes.
