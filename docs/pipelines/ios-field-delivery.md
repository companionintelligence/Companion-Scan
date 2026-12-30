# iOS Quick capture delivery

**Quick capture → Storage → Send in background** starts a single, explicit attempt on the signed-in Scan account. An active network connection is required to authorize a new capture of up to 4 MiB, including media and JSON. The authorization expires after ten minutes. Reopen the same capture on the same account and tap **Check delivery** to see the private receipt. **Stop send** cancels the native transfer and asks Scan to revoke an unused authorization. A request that already arrived may still have a receipt.

## Delivery and privacy

The [Android flow](android-field-delivery.md) and iOS use the same signed-in reservation, one-use body-bound grant, account checks and durable receipt. The iOS app encrypts one packet with AES-GCM and stores its new key separately in a device-only Keychain service. The sealed file is protected until first unlock, written atomically and excluded from backup. Each queued operation is sealed against a random session generation kept in the Keychain. Changing or clearing credentials stops the transfer, invalidates that generation and requires confirmed removal of either the sealed file or the key before the callback completes. A relaunched worker checks for a session and reopens the packet against the current generation. The background request contains only a fixed task identifier. No account credentials, capture IDs or grants go into task metadata.

[Apple documents automatic redirects for background URL sessions](https://developer.apple.com/documentation/foundation/downloading-files-in-the-background). Scan uses an ephemeral foreground session with cookies, URL credentials and caching disabled, and a delegate that refuses redirects. Before the immediate attempt it schedules a network-constrained [processing task](https://developer.apple.com/documentation/backgroundtasks/choosing-background-strategies-for-your-app). If iOS wakes the app, that task can continue or retry with the same sealed packet. Expiration cancels the active attempt. The UI requires a receipt even after a successful HTTP response.

iOS chooses when to run the task and may never wake it before authorization expires. Force-quitting, disabling background work, being offline or restarting can prevent a send. Use **Check delivery** after reopening, then retry if needed. Room models, edits and large files still use foreground transfer.

Before removing a session the shell writes a one-byte sign-out marker in Application Support. If Keychain removal fails or the app is killed, the next launch ignores that credential for both login and background delivery. A failed login keeps the marker. A successful replacement or confirmed deletion clears it. If both local storage and Keychain writes are unavailable, unlock and retry sign-out before handing over the device.

## Verification

Run `node tests/support/check-ios-delivery.mjs` on macOS with Xcode, Node 26 and OpenSSL. It terminates a Swift producer and launches separate Swift senders against a loopback Scan server. A test-only certificate is trusted for that endpoint in those temporary processes. The replay checks failed and interrupted logout across fresh processes, subsequent sign-in, a changed generation, locked storage, deletion failure, a lost key, corrupt files, no ambient cookie, redirect refusal, loss of the confirmation after commit, rejection of the duplicate and one private receipt. The host test uses a throwaway key in place of the iOS Keychain.

Run `npx playwright test --project=chromium-mock tests/mock-android-delivery.spec.ts` against the Vite server for both simulated bridge flows. These checks do not verify iOS scheduling, Keychain, revocation while suspended, lock state or battery policy. Verify those on an approved target before release.
