# Wave 31: the editor opening a place

> **Changing rooms.** Check [the initial Place view](../../../tests/mock-editor-opening.spec.ts) and [what Ask Companion keeps when a room changes](../../../tests/mock-scene-companion.spec.ts) together.

Planned on 2026-12-18. Wave 30 rebuilt the editor (`/editor`, `viewer.html`) and its nine pull requests are merged. Opened
on a slow connection it still shows the page unarranged for half a second, then "Loading world..." for four seconds under the
tools, with names of things floating over a view the camera hasn't been pointed at. A room whose file fails isn't mentioned.
Search says a thing isn't there while its room loads. Switching places goes on listing the old one.

The design is CI-Design's `Companion-Scan/editor/2026-12-18-loading-redesign`, with pictures of today and of the plan. The
owner took its recommended answer to each of its four questions on 2026-12-18 (below).

## What is true today (2026-12-18, main at `547cf99`)

| Fact | Where |
| --- | --- |
| Opening Maple House at 4 Mbps takes 6.4 s: the page paints at 1.6 s, the script lays it out at 2.1 s, the record is in at 2.4 s, the previews at 2.9 s and the full files at 5.9 s. | measured in Chromium, nothing cached |
| Before the script runs the rail lies over the left panel, an empty right panel is open and the view says "Select a scan from the list to view it". The icons are added by the script. | `viewer.html`, `arrangeEditorLayout` |
| The editor waits for every room's full file before it lets you in. It draws the names of things as each preview comes. | `loadWorldProject`, `src/viewer/viewer.ts` |
| A room whose file fails is left out without a word. Its error goes to its Scans tab. | `loadScanIntoWorld` |
| Search looks in the rooms whose files are in. Until the Bedroom's is, "bed" answers "Nothing called bed in Maple House." | `catalogueRows` |
| When every file fails the view says "Nothing could be drawn" and points at a Scans tab that isn't there. | `loadWorldProject` |
| Picking another place leaves the panel listing the one left until the new record is in. | `openPlace` |

## The owner's decisions (2026-12-18)

1. The place opens once every room's preview is drawn. The full files fill in after.
2. The camera moves once, when every room is in or has failed.
3. Names of things show with the open view.
4. On a phone Find is an icon that takes the whole bar when used.

## Rules for every ticket

- Nothing changes on the server, in its data or in what a phone uploads.
- The phone app's 3D view is the same page (`viewer.html`), so each ticket runs the phone's browser tests too. The opening is
  the editor's alone: the phone's pages over it keep their own words and wait as they did.
- Words come from the phone app's vocabulary (`src/ui/fp/*-copy.ts`).
- Browser tests at 1280 x 600, 1536 x 649, 1920 x 1080 and 390 x 844.

## Tickets

| # | Ticket | Needs | Status |
|---|---|---|---|
| 0001 | [Opening a place](0001-opening-a-place.md) | none | built (#522) |
| 0002 | [The top bar on a phone](0002-phone-top-bar.md) | none | built (#523) |

Each one's file is written before its work starts, from the code as it is then.
