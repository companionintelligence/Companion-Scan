# Companion Scan for XREAL Aura

Choose **Companion Scan** for a walk you can save offline. This Android XR app uses a native Home Space panel, Camera2 and head tracking. For spatial controls and tags in the room choose [Scan Unity](https://github.com/companionintelligence/companion-unity/blob/main/Assets/Apps/Scan/README.md). [Scan Probe](../README.md) is a timed diagnostic. Each has its own app ID and private files.

## Choose when to send photos

Connect in **Settings** before the walk. Select **Start scan** and check the destination. Choose **Send live** to send each tracked photo and its camera pose as soon as it is saved on XREAL, or **Local only** to decide later. Without a server the walk stays local. Scan asks again on each connected walk.

The photo count shows what is on XREAL. **Live upload** shows what the server confirmed. If the connection drops, keep scanning. After you finish, reconnect to the same account and choose **Finish upload and reconstruct**. Scan checks the server for missing photos before it registers the walk. Registration needs at least eight photos in one tracking segment.

Use **Withdraw server upload** to remove an unfinished upload while keeping the local copy. This also works for short walks with fewer than eight photos. **Delete** removes the local files. Manage a finished server scan separately in the editor.

## Record a walk

1. Select **Start scan** and allow Camera and Head Tracking. Check the puck for permission prompts. Wait for **Tracking** and a photo count.
2. Look at the floor and ceiling edges. Move a short distance sideways, keeping some of the same detail in view. Watch the most recent saved image and the path. The path shows your motion, not measured wall boundaries.
3. Select **Finish and save**. Review the photos, name the walk and return to **On this device**. Leaving the foreground ends capture. A tracking reset closes the current segment so a new coordinate frame cannot corrupt the old walk.
4. In **Settings**, choose **Scan QR** for your Scan server’s quick sign-in QR. For manual entry, type its address and eight letters. Check the server and approve the matching digits on your computer. The [QR reader](src/test/java/com/companionintelligence/scan/aura/AuraQrTest.kt) accepts direct Scan invitations. Portal QR and spatial hand controls are available in Scan Unity.
5. Open a saved walk and choose **Send for reconstruction**. Check the destination and tap **Send**. A walk needs eight overlapping photos in a single tracking segment to submit. Keep Scan open. A retry uses the existing session for the same photos, server and account. **Check reconstruction** queries the matching job. A saved scan can still lack a point cloud. The web editor may require a separate browser sign-in.

**Identify objects in photo** sends the selected photo to the configured server only after confirmation. **Ask Companion about photo** also sends the question and a summary of candidate detections when signed in. An object in a single view is tentative. Check the source photo. Intrinsics may come from lens specifications and the head pose can stand in for an unreported camera offset. Verify measurements independently.

## Switch accounts on a shared XREAL

Sign in before recording a private walk. Choose **Settings → AI model → Choose** to select a Hub model for photo questions. **Server default** leaves model selection to the server. The [photo question tests](src/test/java/com/companionintelligence/scan/aura/AskPhotoTest.kt) check the model catalog and selected ID.

**Sign out** hides your account library. Reconnect the same server and account to access those photos, including walks never sent to the server. An app restart also requires signing in again. On upgrade, only recordings with a matching, verifiable transfer receipt return to your library. Unverified older recordings remain on disk, outside every library. See the [account recovery tests](src/test/java/com/companionintelligence/scan/aura/AuraServerTest.kt).

**Offline walks are shared with anyone using the same Android profile.** Connecting a server from Settings leaves offline walks separate. To move a single offline walk, open it while disconnected, select **Connect a server** and confirm **Move to library** after connecting. Even one photo can move to your library. You can ask about it after sign-in. Moving a walk does not send photos. Reconstruction still requires at least eight overlapping photos. The [library tests](src/test/java/com/companionintelligence/scan/aura/WalkStoreTest.kt) exercise this transfer.

## Build and compare

Use JDK 21 and Android SDK platform 36. Run from `android-xr/` for the arm64 puck on API 34 or later.

```sh
./gradlew :scanner:testDebugUnitTest :scanner:assembleDebug :probe:testDebugUnitTest
```

The APK is `scanner/build/outputs/apk/debug/scanner-debug.apk`. Check the launcher label **Companion Scan** and ID `com.companionintelligence.scan.aura`. This is a debug build. For a cable-only test, run a local Scan server on port 18719 with its own private data directory. Forward only that port on the intended puck with `adb -s "$PUCK" reverse tcp:18719 tcp:18719`. Choose **Settings → Use Mac over USB**. Only that loopback origin permits HTTP. Other servers use HTTPS. Remove the forward with `adb -s "$PUCK" reverse --remove tcp:18719` after testing.

[Capture tests](src/test/java/com/companionintelligence/scan/aura/WalkJournalTest.kt) exercise the recording boundary. [Local storage tests](src/test/java/com/companionintelligence/scan/aura/WalkStoreTest.kt) exercise partial walks. [Transfer tests](src/test/java/com/companionintelligence/scan/aura/AuraServerTest.kt) cover upload receipts and account continuity. [Sign-in](src/test/java/com/companionintelligence/scan/aura/AuraQrTest.kt), [photo questions](src/test/java/com/companionintelligence/scan/aura/AskPhotoTest.kt) and [job status](src/test/java/com/companionintelligence/scan/aura/AuraSolveTest.kt) have separate checks. For a hardware result, record the actual photo count, any tracking interruptions, save confirmation and job outcome separately.

## Check the Home Space preview

Open **Settings → About → Third-party notices** to read the notices offline. Home links the Google privacy policy, terms and Play Services for AR. The [manual Android XR job](../../.github/workflows/quest-build.yml) compares the [release lock](gradle.lockfile) with Gradle and [checks the packaged notices](../../tests/unit/node/aura_notices.test.ts) in the scanner APK. The diagnostic probe remains a separate app.

[ScannerNotices](build.gradle.kts) generates the asset from the reviewed release dependencies for both variants. The 68 runtime coordinates exclude the three Kotlin BOMs. The [ARCore SDK](https://dl.google.com/dl/android/maven2/com/google/ar/core/1.56.0/core-1.56.0.pom) carries the ARCore Additional Terms of Service. The other 67, including the [Impress binary](https://dl.google.com/dl/android/maven2/com/google/ar/impress/1.0.0/impress-1.0.0.pom), declare Apache 2.0 in their Maven metadata or parent POM.

When dependencies change, regenerate the lock in `android-xr/` with `./gradlew :scanner:dependencies --configuration releaseRuntimeClasspath --write-locks`. Review the changed POMs, inherited licences and any notices in the JARs or AARs. Adjust the text and tests if needed before updating the reviewed fingerprint. The fingerprint covers the sorted non-BOM coordinates joined by one newline with no final newline. It does not verify the library binaries.

For a local release rehearsal, use Node from `.node-version` and run from the repo root.

```sh
(cd android-xr && ./gradlew :scanner:testDebugUnitTest :scanner:assembleRelease)
apk=android-xr/scanner/build/outputs/apk/release/scanner-release-unsigned.apk
unzip -p "$apk" assets/THIRD-PARTY-NOTICES.txt > android-xr/scanner/build/packaged-notices.txt
AURA_NOTICES_FILE=android-xr/scanner/build/packaged-notices.txt node --test tests/unit/node/aura_notices.test.ts
```

The release APK is an unsigned preview. The job does not sign for distribution, install on a device or submit to a store.
