# Location in a Scan room walk

This note describes the 0.2.10 candidate for store review. It covers the room scanner in a browser and the Android and iOS mobile shells. It does not describe the standalone viewer or native headset apps. No store declaration has been made from these findings.

## Suggested description for reviewers

> Location is optional. When the scanner already has permission, it requests high-accuracy location updates during the first minute of a room walk to help place the scan on a map. Tapping Finish or leaving the foreground stops those requests. Continuing the walk can use the time left in that same minute. A saved or exported scan can include coordinates, accuracy, altitude, time and compass bearing. You can scan without sharing a location.

[Walk lifecycle tests](../../tests/unit/node/wp-walk-location.test.ts) · [Start and Finish in Chromium](../../tests/mock-start-tap-race.spec.ts) · [Export fields](../../tests/unit/node/geo_session_export.test.ts)

## Scope and evidence

| Question | Behavior checked |
| --- | --- |
| What starts collection? | The first AR pose opens one 60-second window. A tap while the app is loading starts no watch. Unknown, denied or late permission results cannot start a stopped walk. [Browser tests](../../tests/mock-start-tap-race.spec.ts) and [permission tests](../../tests/unit/node/wp-walk-location.test.ts) |
| Why request multiple fixes? | The scan uses the most accurate usable fix in that window. The latest available fix from this walk can serve as a fallback. A previous page's cached fix cannot supply the next walk. [Sampler tests](../../tests/unit/node/geo_session_seed.test.ts) and [walk tests](../../tests/unit/node/wp-walk-location.test.ts) |
| Which services stop? | Android and browser release the WebView or browser GPS watch. iOS releases both Core Location managers, including the one used for true north. The page can continue using magnetic orientation for camera calibration while the walk remains active. Review retains the recorded fix and its bearing reference. [Android and iOS stand-ins](../../tests/unit/node/wp-walk-location.test.ts) and [heading tests](../../tests/unit/node/wp-geo-map-bearing-reference.test.ts) |
| Does **Suggest the nearest place** control this? | This separate setting defaults off. Turning it on lets a new Place use an available fix: the page's own, or else the fix of the last walk in this browser tab, without its bearing, until 10 minutes after that walk ended and only while location is still allowed. A walk reads its position in its first minute, so this holds after a long walk too. It does not control room geotags. [Settings tests](../../tests/unit/node/footprint_settings.test.ts), [Place tests](../../tests/unit/server/place_geopose_north.test.ts) and [kept fix tests](../../tests/unit/node/geo_tracker_place_fix.test.ts) |
| Who can receive coordinates? | An export or a save to the chosen Scan server can carry the geotag. After separate consent, the Scan server can look up a street address at OpenCage, with the position rounded to about 11 m. The phone itself sends coordinates to no geocoder. [Export tests](../../tests/unit/node/geo_session_export.test.ts), [consent tests](../../tests/unit/node/wp-capture-core-geo-privacy.test.ts) and [data recipients](../operations/PRIVACY.md) |

## Before submitting a declaration

The [Android source manifest](../../mobile/android/app/src/main/AndroidManifest.xml) requests coarse and fine location. The [manifest check](../../tests/unit/node/wp-walk-location.test.ts) checks for background and location foreground-service permissions. Inspect the merged manifest in the exact signed bundle as a separate release step. Describe the feature as **optional scan geotagging**. These tests establish no need for live tracking, background location or mandatory precise access.

The Chromium checks use a scripted AR runtime. The platform tests use simulated location providers and a controlled clock. They cannot establish actual OS behavior or the accuracy of a real GPS fix. Before attesting, exercise these paths on signed Android and iOS builds with a test location and a private server.

1. With location ungranted, start a walk and verify the absence of a location prompt. Save it and inspect the exported metadata for absent coordinates.
2. With permission already granted, start a walk. Check the OS location indicator at Finish, in the background and after one minute. Return with **Keep scanning** before and after expiry. Check the original deadline still applies.
3. Save and reopen the scan. Verify the map placement and the exported coordinates, accuracy and bearing reference. Start a new walk with permission withdrawn and check that the old location does not return.
4. Check that the scanner sends no coordinate requests to any geocoder, with address lookup on or off. With it off, check that an uploaded scan gets no street address. Repeat with explicit consent on a controlled test setup and check that the scan's address comes from the Scan server.
