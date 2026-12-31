# Android Quick capture delivery

Under **Quick capture → Storage**, Android offers **Send in background** for a new local capture on a signed-in HTTPS Scan server. **Allow one send** grants Android permission to try for ten minutes. It can send one capture at a time, up to 4 MiB including JSON and encoded attachments. It starts online, while the original account can still be checked.

Reopen **Inbox** on the original server and account. Choose **Check delivery** on the capture. A queued job does not mean the server received it. **Stop send** cancels the local job and requests revocation. If the server already committed that exact capture, the app shows its receipt. Delete a received capture separately. If connectivity fails during cancellation, check again before treating cancellation as confirmed.

## Delivery boundaries

* The editor saves the draft and fingerprint together before dispatch. The ordinary sender skips these entries. Editing and deleting a pending copy wait for reconciliation. IndexedDB keeps the local original after delivery.
* The authenticated reservation checks the owner and issues an expiring, single-use authorization for one new observation ID and the SHA-256 digest of its serialized content. The server holds a hash of that authorization. It checks current email eligibility and atomically consumes the grant with the insert. The write-only endpoint refuses ambient login credentials. Only the original account can look up the receipt.
* Before requesting a grant, Scan reads a random one-use marker from Android. A credential change or cancellation invalidates that marker. A delayed response cannot restage the capture after logout. Android's Keystore store cancels staged work when a sign-in it seals changes. A phone whose Keystore refuses the server's session token keeps it in the WebView, so there the app requests that cancellation itself. Signing out waits up to five seconds for cancellation and warns if the bridge cannot confirm it.
* If Android reports no matching active packet while the server is waiting, **Check delivery** requests cancellation under the original account. A receipt committed in the meantime still wins. A temporary file read error leaves the send pending.
* The native packet binds the HTTPS origin, grant, capture ID, expiry and body in a private, no-backup Android Keystore encrypted file. JobScheduler receives only a dispatch generation and expiry. The delivery client refuses redirects and HTTP authentication challenges. Its dedicated OkHttp connection uses no cookie jar, so it cannot read or set WebView session cookies. A retry requires a new scheduled attempt. Changing server or ending local access cancels staged work. A request already in transit may have reached its original server. The server authorization expires independently.
* Android decides when a network job runs. A force-stop, reboot, lack of connectivity, lost key or delay past expiry may require reopening the capture to check and resend. Larger files, edits, room scans, 3D models, Place attachment and web continue through their existing foreground paths. [iOS delivery](ios-field-delivery.md) uses the same authorization with a separate scheduler.

## Checks

Run from the repo root with Node 26, OpenSSL and JDK 21 available. Sync the Android project first. The host replay uses the OkHttp, Okio and Kotlin jars from the release lockfile in your Gradle cache.

```sh
(cd mobile/android && ./gradlew :app:compileReleaseJavaWithJavac)
node --test tests/unit/server/observation_delivery.test.ts
node tests/support/check-android-delivery.mjs
# With the Vite development server running
npx playwright test --project=chromium-mock tests/mock-android-delivery.spec.ts
# After syncing the Android project
(cd mobile/android && ./gradlew :app:compileDebugJavaWithJavac)
```

The service test supplies distinct start and stop parcels to the production job callbacks using host-side Android doubles. It checks disconnect and retry behavior for a fresh, expired, missing or replaced packet. The JVM replay uses a temporary key and loopback TLS. It halts the producer, installs an unrelated cookie handler and checks that no request or response touches it, refuses a redirect and a sign-in challenge, delivers through a fresh JVM, drops the reply after SQLite commits and retries from another JVM. The browser replay uses a simulated bridge. These tests do not establish Android scheduler wake-up, hardware Keystore behavior, OEM battery policy or delivery while locked. Verify those on an authorized target before advertising unattended delivery.
