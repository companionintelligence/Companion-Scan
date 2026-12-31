/**
 * Central declarations for every browser-storage key this app uses:
 * localStorage keys, a sessionStorage key, IndexedDB database names, and the
 * service worker's Cache Storage bucket name + Background Sync tag.
 *
 * ADR 0001 (docs/adr/0001-reuse-existing-domain-model.md), "reuse, don't
 * duplicate": one declaration per key, everything else imports it. Before
 * this file existed, each of these was a per-file literal, re-typed again in
 * Playwright tests — the reuse violation this module fixes.
 *
 * EVERY VALUE BELOW IS FROZEN FOREVER. They name persisted user data
 * (IndexedDB scan sessions, the offline upload queue, FTUE onboarding
 * state, in-flight geo state) or a service-worker contract. Renaming any of
 * them silently orphans existing users' data under the old key instead of
 * erroring — see each constant's comment for the specific consequence, and
 * CLAUDE.md's "Do not rename" registry for the subset already documented
 * there (the IndexedDB DB name, the geo-fix session key, the onboarding
 * key, and the service-worker cache/queue/sync names all appear in both
 * places).
 *
 * `public/sw.js` and `public/test-fixtures/xr8-mock.js` cannot import this
 * module — both are classic (non-module) scripts loaded via a plain
 * `<script>` tag / `navigator.serviceWorker.register()`. They keep their own
 * literals plus a comment pointing back here; `sync.test.ts` (repo root)
 * reads them as text and asserts the literals haven't drifted from this
 * file.
 *
 * Runtime-agnostic: safe to import from src/ (Vite/browser) and tests/
 * (Playwright, already TypeScript). Not imported by server code —
 * these are all browser-only storage keys.
 */

/**
 * localStorage key: arms the remote-log relay (installRemoteLog) when set
 * to '1' (or via `?debug=remote`). Read by src/debug/remote-log.ts.
 * Not persisted user data, but renaming it breaks remote-debugging for
 * anyone who already has the old key set — their console output silently
 * stops forwarding until they notice and re-arm under the new name.
 */
export const REMOTE_LOG_KEY = 'remote-log'

/**
 * localStorage key: the user's saved inference-path preference
 * ('server' | 'webgpu'). Read/written by src/inference/router.ts.
 * Renaming it silently resets every existing user back to the default
 * server path on next load — not destructive, but a surprising regression
 * of a saved preference.
 */
export const INFER_MODE_KEY = 'infer-mode'

/**
 * localStorage key: '1' once the 3D view's first-time hint ("Drag to look around. Pinch to zoom. Two fingers to move.")
 * has gone, after the first drag or pinch (wave 29's 0012, src/viewer/room-view.ts). Renaming it shows the hint once
 * more to everyone: harmless.
 */
export const ROOM_VIEW_HINT_KEY = 'companion-scan-3d-hint'

/**
 * localStorage key: '1' once the editor's first-visit hint ("Drag to look around. Scroll to zoom. …") has gone, after the
 * first drag or scroll of its view (wave 30's 0006, src/viewer/viewer.ts). Renaming it shows the hint once more to
 * everyone: harmless.
 */
export const EDITOR_HINT_KEY = 'companion-scan-editor-hint'

/**
 * localStorage key: '1' once a first tripod spot is done on this phone, so Tripod's How this works starts closed (wave
 * 29's 0014, src/ui/fp/tripod.ts). Renaming it opens the disclosure once more for everyone: harmless.
 */
export const TRIPOD_SEEN_KEY = 'companion-scan-tripod-seen'

/**
 * localStorage key: `{ origin, at }`, when the Scan server in use last answered this phone (wave 29's 0016,
 * src/project/server-problem.ts). Home's Not answering card says it under Details. Renaming it leaves that time out until
 * the server answers again: harmless.
 */
export const SERVER_ANSWERED_KEY = 'companion-scan-server-answered'

/**
 * localStorage key: marks the FTUE onboarding overlay as already shown.
 * Read/written by src/main.ts. Do not rename — every existing user would
 * see the onboarding flow again on next launch. (CLAUDE.md "Do not
 * rename".)
 */
export const ONBOARDING_KEY = 'companion-scan-onboarded'

/**
 * localStorage key: the person's Appearance choice for the redesign's pages, `light`, `dark` or `system` (unset reads
 * as `system`). Read by src/ui/theme.ts and by the boot line in index.html's head, which must agree with it
 * (tests/unit/node/footprint_tokens.test.ts). The name is Companion Memory's, so the two apps share one word for it.
 */
export const THEME_KEY = 'vite-ui-theme'

/**
 * localStorage key: the Scan server a native shell talks to, as an https origin
 * the person typed on the first-run screen or in the editor. Read/written by
 * src/shared/api-base.ts, and only inside a shell: the hosted web app never
 * reads it. Renaming it silently disconnects every installed app from its
 * server until the person types the address again.
 */
export const ANDROID_SCAN_MODE_KEY = 'companion.scan.android.mode.v1'
export const SCAN_SERVER_KEY = 'companion-scan-server'

/**
 * localStorage key: this device's answer to "show map tiles from <host>?", as JSON
 * `{ "host": string, "allowed": boolean }`. Read/written by src/geo/basemap-layer.ts, once
 * per device and shared by the scanner drawer and the editor map, which are one origin. The
 * answer belongs to the host it named: a server that later names another tile host asks again.
 * Brand new, so nothing depends on the old name yet; treat it as frozen from here on, because
 * renaming it would ask every device again, and a declined answer would be forgotten.
 */
export const BASEMAP_CONSENT_KEY = 'companion-scan-basemap-consent'

/**
 * localStorage key: this device's answer to "may the Scan server look up the street address?", for
 * the route the server's lookup takes (`addressLookupHost`, src/geo/geocode-consent.ts), as JSON
 * `{ "host": string, "allowed": boolean }` (the same shape as BASEMAP_CONSENT_KEY's, through
 * src/geo/consent.ts). Read/written by src/geo/geocode-consent.ts, once per device and route. No
 * answer means the scan goes without `geoAddressLookup` (wave 14, F-08; wave 32). Treat it as
 * frozen, because renaming it would ask every device again and a declined answer would be forgotten.
 */
export const GEOCODE_CONSENT_KEY = 'companion-scan-geocode-consent'

/**
 * sessionStorage key: caches the most recent GeoTracker fix so a page
 * reload mid-session doesn't lose GPS/compass state. Read/written by
 * src/geo/geo-tracker.ts (there as `SESSION_KEY`). Do not rename — breaks
 * in-flight geo-anchoring state for any tab that already wrote the old key.
 * (CLAUDE.md "Do not rename".)
 */
export const GEO_FIX_SESSION_KEY = 'ci-xr-geo-fix'

/**
 * The place Home shows and the walk scans into (wave 29, 0004), as `{ projectId }`. src/main.ts writes it to
 * sessionStorage, for this tab, and to localStorage, so the app opens on the same place next time; it reads this tab's
 * value first. With nothing kept, the app opens the place this phone last scanned in, or the only one there is
 * (`placeOfThisPhone`, src/project/place-list.ts). A kept `projectId: null` is no place, so Home
 * opens none, the first save creates Home and exports use projectId:null.
 */
export const PLACE_SELECTION_SESSION_KEY = 'ci-xr-place-selection'

/** Server and ids from the last authorized place list. Cleared on sign-out, never contains names or credentials. */
export const PLACE_ACCESS_KEY = 'ci-xr-place-access-v1'

/**
 * IndexedDB database name for the scan-session store (detections keyed by
 * sessionId). Read/written by src/scene/store.ts. Do not rename — orphans
 * every existing user's persisted session data, since the browser opens a
 * fresh, empty database under the new name instead of finding the old one.
 * (CLAUDE.md "Do not rename".)
 */
export const SCAN_DB_NAME = 'ci-xr-scan'

/**
 * IndexedDB database name for the Places store: the Places themselves, their scans, their reference photos and a frame
 * not yet sent (src/project/project-store.ts). Do not rename — orphans every existing user's Places, which are records
 * of their own and not data a later scan regenerates. Five Playwright specs type it as a literal too. It belongs in
 * CLAUDE.md's "Do not rename" table beside `SCAN_DB_NAME`; wave 14 adds it there (F-49).
 */
export const PROJECTS_DB_NAME = 'ci-xr-projects'

/**
 * localStorage keys a native shell keeps its Companion sign-in in (FN-044): the session token
 * (src/shared/shell-sign-in.ts writes it), the PKCE verifier of a sign-in it started, and the one-time codes of the
 * latest sign-in returns it was handed. src/shared/api-base.ts imports and re-exports these three, so this is the one
 * declaration. Do not rename: a shell that already signed in would read as signed out, and a sign-in in flight could not
 * be finished.
 */
export const SHELL_SESSION_KEY = 'companion-scan-shell-session'
export const SHELL_SIGN_IN_PENDING_KEY = 'companion-scan-shell-sign-in'
export const SHELL_SIGN_IN_CODES_KEY = 'companion-scan-shell-sign-in-codes'

/**
 * Keys of the Companion Portal sign-in a native shell runs with a code (the device grant,
 * src/shared/portal-device-sign-in.ts):
 *
 * - PORTAL_ADDRESS_KEY: the Portal address the person set on this device, an https origin, when it is not the build's.
 * - PORTAL_SESSION_KEY: the Portal tokens, the appliance they are addressed to and the Scan server found for it
 *   (src/shared/portal-session.ts). The desktop app keeps the JSON in localStorage under this name. The iOS app keeps
 *   it in the Keychain item of this name, and localStorage holds only the word `keychain` here. The Android app seals
 *   it, without its access token, in the ScanKeystore plugin's file of this name, and localStorage holds only the
 *   word `keystore` here, or `lost` once a sealed one could not be opened. So a page reads a phone's store for it
 *   only on a phone that has kept one. The name is the sealed file's name too (KeystoreSeal.isAllowedName).
 * - PORTAL_SIGN_IN_PENDING_KEY: the code being shown, kept for at most its five minutes, so a sign-in survives the
 *   app being reloaded while the person approves it in the browser.
 *
 * Brand new, so nothing depends on the names yet; frozen from here on. Renaming the session key signs every
 * device out of the Portal (its refresh token stays valid at the Portal for up to seven days, unused), renaming the
 * address key sends a device back to the build's Portal, and renaming the pending key loses a sign-in in flight.
 */
export const PORTAL_ADDRESS_KEY = 'companion-scan-portal'
export const PORTAL_SESSION_KEY = 'companion-scan-portal-session'
export const PORTAL_SIGN_IN_PENDING_KEY = 'companion-scan-portal-sign-in'

/**
 * IndexedDB database name for the service worker's offline upload queue
 * (queued POST/PUT/PATCH requests awaiting network). Declared here for
 * src/pwa.ts and Playwright tests; public/sw.js keeps its own literal
 * (classic script, cannot import) — see the pointer comment there and
 * sync.test.ts. Do not rename — breaks the offline upload queue for anyone
 * with a stale service worker still installed; queued uploads become
 * unreachable under the new name. (CLAUDE.md "Do not rename".)
 */
export const OFFLINE_QUEUE_DB_NAME = 'companion-scan-offline-queue'

/**
 * IndexedDB database name for the scan outbox (src/capture/scan-outbox-page.ts): every scan a writer page captured and
 * the server has not yet confirmed, with its bytes. Its two stores, `scans` and `bodies`, are at version 1. Brand new, so
 * nothing depends on the name yet, and frozen from here on: renaming it leaves every scan waiting on a phone unreachable
 * under the old name (CLAUDE.md, "Do not rename").
 */
export const SCAN_OUTBOX_DB_NAME = 'companion-scan-outbox'

/**
 * IndexedDB database name for camera frames the server refused for sign-in, kept until they can be sent
 * (src/capture/held-frames.ts). Brand new, frozen from here on: renaming it strands the frames of anyone who has
 * some waiting, where they can be neither sent nor deleted.
 */
export const HELD_FRAMES_DB_NAME = 'companion-scan-held-frames'

/**
 * sessionStorage key: this tab has had the app open (src/shared/app-launch.ts). sessionStorage only, because a mark that
 * outlived its tab would let camera frames outlive the run that captured them.
 */
export const APP_RUN_SESSION_KEY = 'companion-scan-app-run'

/** localStorage key: the name of the run of the app there is now, for every tab of it (src/shared/app-launch.ts). */
export const APP_RUN_ID_KEY = 'companion-scan-app-run-id'

/**
 * localStorage key: how many camera frames from before the app was opened were deleted by pages with no line to say it
 * on (src/ui/queue-notice.ts). The next page with one says it.
 */
export const UNSAID_DELETED_FRAMES_KEY = 'companion-scan-deleted-frames-unsaid'

/**
 * localStorage key: the queued uploads the person was asked about and answered "keep waiting" or "send now" for, each with
 * the time it is asked about again (src/ui/queue-notice.ts). It holds queue ids and times only, never an upload.
 */
export const OVERDUE_ASKED_KEY = 'companion-scan-overdue-asked'

/** sessionStorage key: when this tab left the app to sign in (src/shared/app-launch.ts). Coming back is not opening it. */
export const APP_SIGN_IN_KEY = 'companion-scan-signing-in'

/**
 * sessionStorage key: how this tab came to the entry page (/webxr.html, /scanner.html, /quest.html) that forwarded it into
 * the app. Those pages are written out in their own files, with this key spelled the same (src/shared/app-launch.ts).
 */
export const APP_ENTRY_KEY = 'companion-scan-app-entry'

/**
 * Cache Storage bucket name for the service worker's app-shell cache.
 * public/sw.js keeps its own literal (classic script, cannot import);
 * sync.test.ts asserts it matches this constant. Grouped with the queue DB
 * name and sync tag in CLAUDE.md's "Do not rename" registry: renaming
 * breaks the offline upload queue for anyone with a stale service worker
 * still installed, the same way renaming the queue DB name does.
 */
export const SW_CACHE_NAME = 'companion-scan-v3'

/**
 * Background Sync tag used to flush the offline upload queue once
 * connectivity returns. Must stay byte-identical between public/sw.js
 * (registers it in `registerFlushSync()` and listens for it in the `sync`
 * event handler) and src/pwa.ts (also registers it, as a fallback trigger
 * alongside the `online` event listener). src/pwa.ts imports this constant;
 * public/sw.js keeps its own literal (classic script, cannot import) plus a
 * pointer comment, and sync.test.ts asserts all occurrences agree. Do not
 * rename — breaks the offline upload queue for anyone with a stale service
 * worker still installed. (CLAUDE.md "Do not rename".)
 */
export const SW_SYNC_TAG = 'companion-scan-flush'

/**
 * IndexedDB database name for the on-device model-weight cache — wave 05
 * ticket 0002 (docs/factory/05-on-device-inference/0002-browser-model-provisioning.md).
 * Read/written by src/inference/model-provisioning.ts. Brand new as of that
 * ticket, so nothing depends on the old name yet, but treat it as frozen the
 * same way as every other entry in this file from here on: renaming it later
 * would orphan a phone's already-downloaded 2.2 GB of weights under the old
 * database, forcing a silent, unannounced re-download.
 */
export const MODEL_CACHE_DB_NAME = 'companion-scan-model-cache'

/**
 * localStorage key: the persistent-anchor handles (UUID strings) that this
 * browser gave back when asked to keep a runtime anchor across sessions, and
 * which Place and landmark each one marks. Read/written by src/ar/anchors.ts,
 * and used only on a runtime that can persist anchors (Quest Browser; Chrome
 * Android cannot). Brand new, so nothing depends on the old name yet, but treat
 * it as frozen from here on: renaming it orphans every saved handle, and the
 * browser then holds anchors that nothing on this device can name, which still
 * count against its limit on persistent anchors (documented by Meta as 8; whether
 * that is per site or shared by the whole browser is not settled).
 *
 * The handles are device-local on purpose. They mean something only to the
 * browser profile that issued them, so this key is never uploaded, never put in
 * a Place record and never synced. Meta documents that clearing the site's
 * history deletes the anchors; that this list is cleared at the same moment is
 * not documented (UNVERIFIED), and the browser's own list of what it holds
 * (XRSession.persistentAnchors) is reported blank or empty on some Quest builds.
 * So src/ar/anchors.ts asks the browser for every entry, and drops one only
 * after the browser has refused it in several separate sessions.
 */
export const RUNTIME_ANCHOR_STORE_KEY = 'companion-scan-runtime-anchors'

/**
 * localStorage key: whether this device has agreed to send camera frames (keyframes) to its Scan server, and
 * when, and which version of the consent words it agreed to. Read/written by src/capture/keyframe-consent.ts.
 * Brand new, so nothing depends on the old name yet, but treat it as frozen from here on: renaming it makes every
 * device that has agreed look as if it had not, so default-on streaming (D15) stops until each person agrees
 * again, and a device that withdrew would look as if it had never been asked.
 *
 * Per device and per browser profile, never uploaded and never put in a Place or a scan: what a person agreed to
 * on one phone says nothing about another.
 */
export const KEYFRAME_CONSENT_KEY = 'companion-scan-keyframe-consent'

/**
 * localStorage key: the Scan server, and the version of the consent words, a walk last asked about photos for 3D and was
 * not told yes, so that the walks after it do not ask again. It is no answer: nothing is sent, and More and the camera's
 * No 3D photos still ask. Read/written by src/capture/keyframe-consent.ts. Removing it only asks once more.
 */
export const KEYFRAME_ASKED_KEY = 'companion-scan-keyframe-asked'

/**
 * localStorage key: the ids of the capture sessions this device streamed camera frames to, newest last, so that
 * "Delete frames this phone sent" can name them to the server. Read/written by src/capture/keyframe-consent.ts.
 * Brand new, frozen from here on for the same reason as KEYFRAME_CONSENT_KEY: renaming it leaves the frames
 * already sent with no way to be named from this phone. The ids are random and say nothing about a room.
 */
export const KEYFRAME_SESSIONS_KEY = 'companion-scan-keyframe-sessions'

/**
 * localStorage key: when Stop last ended a scan on this device, in epoch milliseconds. A reload or the
 * next start resumes only a scan that began after it, so an ended scan is not carried into the next walk. The ended
 * scan stays in the history. Removing the key only brings back the old resume behaviour.
 */
export const SCAN_ENDED_AT_KEY = 'companion-scan-ended-at'

/**
 * sessionStorage key: when a walk last ended in this tab, in epoch milliseconds. The fix that walk kept (GEO_FIX_SESSION_KEY)
 * is in this tab's sessionStorage too, so its age is counted from this and not from SCAN_ENDED_AT_KEY, which every tab of
 * the device writes. Read/written by src/main.ts. Brand new, frozen from here on: renaming it only makes a fix kept before
 * the rename count from when it was read.
 */
export const WALK_ENDED_SESSION_KEY = 'companion-scan-walk-ended-at'

/**
 * sessionStorage key: `'1'` once a computer's browser in this tab has said "Live scanning isn't available here". From then
 * on Home offers the ways that need no walking first, as on a phone whose walk failed. That page goes back to Home by
 * loading the page again, so the mark has to outlive a reload. It goes with the tab, so the next visit tries a walk again.
 * Read/written by src/main.ts. Brand new: renaming it only makes one tab offer Scan a room again.
 */
export const NO_LIVE_HERE_SESSION_KEY = 'companion-scan-no-live-here'

/**
 * localStorage key: whether auto-capture takes photos by itself while scanning, `'on'` or `'off'`. Absent means on.
 * Written when the person toggles Auto.
 */
export const AUTO_CAPTURE_KEY = 'companion-scan-auto-capture'

/**
 * localStorage key: Settings > Location > Suggest the nearest place (wave 29, 0005), '1' when on. Off at first, as the
 * design has it: with it off, New place sends no pose, so a place has no pin until it is turned on. Read and written by
 * src/ui/fp/settings-screen.ts. Brand new; treat it as frozen from here on, because renaming it turns the switch off
 * on every device that turned it on.
 */
export const SUGGEST_NEAREST_KEY = 'companion-scan-suggest-nearest'

/**
 * localStorage key: which tags each scan this device uploaded holds, as JSON `[{filename, objectIds, at}]`, newest last
 * (src/scene/uploaded-tags.ts). A tag edited or deleted after its scan went up is sent to those scans (TAM-5). Renaming it
 * forgets them: an edit made after that reaches only the phone and the next scan it uploads.
 */
export const UPLOADED_TAGS_KEY = 'companion-scan-uploaded-tags'

/**
 * localStorage key: whether the scanner takes the room with Apple's RoomPlan as a scan ends, `'on'` or `'off'`, on an
 * iPhone or iPad with LiDAR (src/ar/room-model.ts). Absent means on. Written
 * when the person toggles Room outline in More. The name is the one wave 23's plan gives its room-model setting
 * (docs/factory/23-roomplan-capture/0003-room-scene.md), which writes the same two values. Frozen from here on: renaming it
 * turns it on again for everyone who turned it off.
 */
export const ROOM_MODEL_KEY = 'companion-scan-room-model'

/**
 * localStorage key: whether a walk keeps the LiDAR scanner's depth points, with colour, as a layer of the scan's 3D model, `'on'`
 * or `'off'`, on an iPhone or iPad with LiDAR (src/ar/lidar-layer.ts). Absent means off: nothing is asked of the scanner and
 * nothing is kept. Written when the person turns the switch on the start screen. Frozen from here on: renaming it turns the
 * layer off again for everyone who turned it on.
 */
export const LIDAR_LAYER_KEY = 'companion-scan-lidar-layer'

/**
 * sessionStorage key: what the last Finish saved (the place, the room and its name), carried over the reload so the room's
 * page opens and says it once (src/ui/scan-summary.ts). Read and removed on the next start.
 */
export const LAST_SAVED_SCAN_KEY = 'companion-scan-last-saved'

/**
 * localStorage key: set to '1' once a phone app has logged its launch-timing line (src/shared/launch-timing.ts), so
 * the line of a later launch does not say it is the first. Not user data. Renaming it makes the next launch of every
 * installed app say "first launch" once, which would mislead a start-up time read from it (device row N-01).
 */
export const LAUNCHED_KEY = 'companion-scan-launched'

/**
 * sessionStorage key: set to '1' by the first page of a phone app's run that logs the launch-timing line
 * (src/shared/launch-timing.ts). The WebView keeps it across the run's reloads and page changes and starts the next run
 * without it, so a later page of the same run says "page load", not "relaunch". Not user data.
 */
export const LAUNCH_SESSION_KEY = 'companion-scan-launch-session'

/**
 * localStorage key: the editor's side panels as they were last left in a window with room for both: which are closed
 * and the left one's tab (src/viewer/editor-layout.ts). Renaming it opens both panels once more.
 */
export const EDITOR_PANELS_KEY = 'companion-scan-editor-panels'

/** Session only. Where to return after sign-in, with a short expiry. Never a room code or an account. */
export const CAPTURE_RETURN_KEY = 'companion-scan-capture-return'

/** Device-local opt-in for fixed Sentry error categories. Separate from the debug relay. */
export const DIAGNOSTICS_KEY = 'scan.diagnostics.v1'

/** A previous account left this browser. Never infer ownership of an older,
 * unscoped walk. A signed Hub login can replace the lock with a random
 * local queue partition that expires at the next account boundary. */
export const WALK_ACCOUNT_BOUNDARY_KEY = 'companion-scan-walk-account-boundary'

/** Quick capture. Private drafts and their upload state are partitioned by owner and server. */
export const FIELD_OBSERVATIONS_DB_NAME = 'companion-scan-field-observations'

/** localStorage: the names of the 3D models this phone keeps itself (src/ui/kept-models.ts), as a JSON object from file name
 * to name. A model's entry goes with it. Renaming the key shows the models by date alone. */
export const KEPT_MODEL_NAMES_KEY = 'companion-scan-kept-model-names'

/** localStorage: the origin of the server that last said sign-in is off (src/shared/scan-destination.ts). Any other answer of
 * the server, or a sign-out, removes it. Renaming the key forgets it: until that server answers again, a scan made after the
 * app was opened stays on this device and is not sent later. */
export const OPEN_SERVER_KEY = 'companion-scan-open-server'

/** localStorage: the places this phone has been asked about sending to Companion Memory (src/ui/fp/memory-keep.ts), as a JSON
 * list of their ids. One asked once more has the time of the yes that no longer held after its id. Renaming the key asks
 * again. */
export const MEMORY_ASKED_KEY = 'companion-scan-memory-asked'
