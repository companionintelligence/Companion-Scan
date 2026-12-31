# Field observations and photo handoff

Use Quick capture, under **More ways to scan** on Home, to record a room detail without starting a 3D walk. Add an arrow or circle to a photo, attach a short voice note and record checklist progress. In the Mac app, **Voice** opens the file chooser for a sound file, because the app does not use the microphone. Sign in before capturing for account sync. Changes save on this device. Choose **Send** to upload to the original Scan account. A server receipt confirms storage. It says nothing about the completeness of a job or the accuracy of a measurement.

## Request another angle

Use **Check my tags** in Ask Companion, then **Save a photo request** on a supported evidence row. Open **Quick capture → Inbox** after the walk. A request starts unverified. Attach a photo and check that it shows the required detail before approving it. Changing the media clears the previous review. The [request tests](../../tests/unit/node/scene_shot.test.ts) check the account and server binding. [Photo hints](../../tests/unit/node/observation_detail.test.ts) flag small or low-contrast input. Even a sharp photo can show the wrong item. The [comparison test](../../tests/unit/server/observation_duplicate.test.ts) detects identical source JPEGs with different annotations. It cannot prove a new viewpoint.

For a walk with supported geometry, inspect the [local preview at Finish](../../tests/unit/node/finish_preview.test.ts). It samples one tracking segment. A stored draft, a server receipt and a finished model are different states. Leave the app open for delivery or reopen it on the same account and server. Closed-app native transfer is outside this workflow.

## Review a return visit

1. Open a synced capture and choose **Visit brief**. Choose another saved capture under **Compare with**. The earlier visit is A. Dates in the copied draft use UTC.
2. Check open, documented and approved counts. Only identical, unambiguous checklist labels are compared. Identical text can describe different physical objects. The suggested next step comes from the latest selected capture.
3. **Copy draft** copies private text, including checklist items. It includes no photos or links. Review sensitive details before pasting.
4. For a handoff with two photos, choose **View photo [A]** and **View photo [B]**. Check both full images, including the background. Arrows and circles are baked in and do not redact sensitive information.
5. Choose **Create 1-hour photo link** and copy it. The guest sees only photos A and B. No draft, titles, notes, location labels, checklist, timestamps, audio, video, original files or other scans are included.
6. To revoke access, choose the same pair and **Stop sharing this pair**. This control also works without reopening the photos. A new pair link replaces the previous one even when selected in reverse order. Editing or deleting either source on the server invalidates the pair. Separate one-capture links are managed independently.

For a single capture, **Preview & share** opens **Share a copy**. It includes the title, note and optional marked JPEG shown in its preview. A video is never attached to that link. Anyone who receives either kind of link can forward it or save a copy. Expiry and revocation block subsequent requests. They cannot recall an image someone has already downloaded or opened.

## Mark a wall and delegate a task

Open **Check floor plan → Pin field evidence → Load my captures** on an original plan. Choose your synced capture, then a wall. Tap the elevation or enter distances in metres from the wall start and above its base. Check the point on the plan, its XYZ readout and **View evidence** before choosing **Save pin**. **Remove pin** keeps the capture. Undo draft edits to use this panel.

The [geometry tests](../../tests/unit/node/field_position.test.ts) cover measured wall limits, vertical offsets, axis direction and plan changes. A pin records your manual placement. It cannot verify camera pose or identify an object by its name. Each pin belongs to an account, a saved capture revision and one exact plan file and revision. A revised plan needs a fresh placement. Each capture can have one point per plan across up to eight plans. Moving or removing a pin checks its previous position to avoid overwriting changes from your other devices. No pin is part of the exported drawing or photo link.

To delegate one checklist item, sign in with separate accounts on the same Scan server.

1. The recipient opens **Quick capture → Inbox → Team tasks → Get receiving code** and privately sends the code to the person assigning the work. A new code replaces the old one. Each works once for ten minutes. The app hides the code at expiry and checks whether it was used or cancelled every 15 seconds while the page is visible.
2. The sender opens a synced capture, chooses **Assign a task**, checks the source of the code and reviews the exact text before choosing **Assign this text for 7 days**. Remove sensitive details from the task before sharing.
3. The recipient chooses **Refresh tasks**, does the work and selects **Report done**. The sender refreshes to see the report and checks the evidence separately. A report leaves the original review state unchanged.
4. The sender can use **Revoke task** to block future requests. Updating or deleting the server capture clears its tasks and pins. Recipients can retain text they have already read.

The server checks access at request time and removes expired team records during its minute sweep and on restart. The [access tests](../../tests/unit/server/field_work.test.ts) cover account changes, expiry, one-use codes, revocation and stale revisions. The recipient sees task text, deadline and report status. The task grants no access to the Place, capture, annotations or media.

## Private HTTP API

All routes in this table are relative to `/api/scan/observations`. Use a verified Scan session (cookie or Authorization bearer) and `X-Scan-Owner` with the percent-encoded account subject. Requests with a JSON body require `Content-Type: application/json`. Sign-in must be enabled and the account allowed on the destination. Room and project are descriptive labels, never authorization. There is no public list.

| Method and suffix | Input and outcome |
| --- | --- |
| GET root | Returns `observations` containing private receipt summaries without source media. |
| POST root | Accepts a [FieldObservation](../../src/shared/field-observation.ts) and returns `id`, `updatedAt`, `receivedAt` in a receipt. |
| GET /{id} | Returns the original observation, receipt time and active single-link expiry if any. |
| DELETE /{id}?updatedAt={revision} | Erases the matching server copy and invalidates its links. A reserved account and ID prevent delayed retries from restoring deleted data. |
| GET /{id}/preview | Returns `updatedAt` and sanitized evidence. Does not publish it. |
| POST /{id}/share | Requires `updatedAt`. Optional `minutes` is 1–1440, default 60. Replaces the single link and returns `path` and `expiresAt`. |
| DELETE /{id}/share | Stops the single link only. |
| POST /brief | Accepts `{ receipts: [...] }` with one or two references. Returns a deterministic draft and citations. Never calls a model or sends a message. |
| POST /pair/share | Accepts exactly two distinct saved JPEG references in preview order. Returns one path and expiry one hour after issue. |
| POST /pins/list | Supply the exact plan fingerprint in `source` to list your pins on this revision. |
| POST /pins/move | Supply `previous` and `pin` references for the same capture and plan revision. A stale edit receives HTTP 409. |
| POST /pins or /pins/remove | Creates one [wall reference](../../src/shared/field-work.ts) or removes the exact matching pin. The viewer checks geometry against the original plan. |
| GET /team | Lists active sent and received tasks. |
| POST /team/code or /team/cancel | Send `{}` to issue a one-use receiving code or cancel it. |
| POST /team/valid | Supply `code` to check whether your own invitation is still valid. |
| POST /team/assign | Supply `id`, `updatedAt`, `taskId`, matching `text` and receiving `code`. |
| POST /team/report or /team/revoke | Supply `ticket`. Only the recipient can report and only the sender can revoke. |
| POST /pair/revoke | Accepts the same two references in either order. Stops the pair without disclosing whether it was active. |

A reference contains `id`, `updatedAt` and optionally `receivedAt`. Times are Unix milliseconds. Exact retries return the original receipt. A changed payload at the same revision, an older revision or a changed capture time conflicts. An edit must include `?baseUpdatedAt=` with the original received revision. The server replaces the stored copy only if that revision still matches and the new timestamp advances. Exact retries still succeed after an acknowledgement was lost. Retain both drafts locally when resolving a conflict. Concurrent edits are not merged and a device clock is not a trusted chronology.

The server honors an explicit pair request for two owned JPEG revisions, with or without marks. The preview step is enforced by the client UI. No identity or signature is collected from a recipient.

The separate guest path `/api/scan/observation-view` takes the secret from the returned URL fragment and clears it from the address bar. It sends the secret in a same-origin POST body without credentials. The server looks up a digest, checks expiry and issuer eligibility, and returns only the projection. Keep returned links out of logs and analytics. The recipient needs network access to that Scan server. A copied link does not make a private network reachable. The app creates no external invitation. The owner decides who receives the link.

## Boundaries and verification

- [Validation and rendering](../../server/observations/evidence.ts) cap JSON requests at 19 MiB, one JPEG or video at 12 MiB, one audio clip at 2 MiB, marks at 50 and checklist items at 64. Photos over 24 megapixels cannot be previewed. Published photos are decoded, oriented and re-encoded up to 1920 pixels on the long edge without original metadata. Private audio and video are stored as supplied, without playback guarantees.
- [Storage](../../server/observations/store.ts) uses SQLite under the configured scans directory. Protect the directory and backups as private media. Expired projections are unavailable to guests and may remain on disk until cleanup, replacement, revocation or deletion. Normal sign-out does not erase server data. The server owner's `DELETE /scans?confirm=delete-all` erases every account's captures. Copies on phones stay. What is sent, how long it is kept and how to delete it: [PRIVACY.md](../operations/PRIVACY.md#quick-capture).
- [Account and network guards](../../src/ui/fp/observation-store.ts) keep pending work with its original destination. A device-only record is not a server backup. The [brief](../../src/ui/fp/observation-brief.ts) needs connectivity to fetch saved evidence. No one checks whether a reviewer actually examined a preview. Approval is a human-entered status.
- Run the [server suite](../../tests/unit/server/field_observation.test.ts) with `node --test tests/unit/server/field_observation.test.ts`. It covers restart, isolation, stale revisions, projection contents, pair replacement, revocation, expiry and edit invalidation.
- [Quick capture browser coverage](../../tests/mock-quick-capture.spec.ts) exercises the offline flow with simulated accounts. [PWA reconnect](../../tests/unit/node/wp-main10-pwa-flush.test.ts) and [queue notices](../../tests/unit/node/wp-held-uploads.test.ts) cover blocked workers. For paired handoff, repeat the steps above in two independent browser profiles. Reopen the revoked link and confirm no photos load.


### Replay nine field visits

Run `node tests/support/replay-field-visits.mjs "$INPUTS" "$OUTPUT"` from the repository root. Use a fresh output path and the nine-room input tree from [the RGB-D renderer](../../tests/support/render-geometry-pairs.mjs). The [browser test](../../tests/support/replay-field-visits.mjs) uses a synthetic account, real SQLite routes and one local photo per room. It blocks the network during import after opening Quick capture. Chromium runs in offline mode. WebKit intercepts HTTP so local file decoding still works. The test checks marking, checklist attachment, receipt, private review, guest read and revocation. Physical camera, microphone, native OS background transfer and cold login are separate checks.


### Replay team tasks and wall points

Run [the two-account replay](../../tests/support/replay-field-work.mjs) with rendered inputs, the nine matching original plan JSON files in their own directory and a fresh output path.

```sh
node tests/support/replay-field-work.mjs inputs plans evidence
```

The replay uses synthetic sessions, local SQLite, Chromium and WebKit. It checks that the sender can revoke after a recipient report and that the original checklist stays open. For each room it places a manual test point, reopens the plan, checks the offsets and requests the room image. These synthetic points exercise the controls and persistence without measuring physical alignment.
