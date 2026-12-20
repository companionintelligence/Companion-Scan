# Wave 30: the editor on a computer

> **Menus and edits.** For the editor’s current controls, check [menu placement](../../../tests/mock-editor-panel-reach.spec.ts) and [preview, rename and undo](../../../tests/mock-companion-edit.spec.ts).

Planned on 2026-12-17. Wave 29 rebuilt the phone app. The editor (`/editor`, `viewer.html`) kept the layout it had
before: six tabs that work two panels, four places that decide what the view shows and no way to go to a room. The owner
asked for a review of it, accepted the plan that came out of it the same day and settled five questions (below).

The home's plan becomes the way around the editor. One panel on the left holds the plan and the lists under it, and it
closes to a rail in a window of any size. A panel on the right exists only while something is picked. One row of tools, one
menu for what the view shows and one menu for places.

## What is true today (2026-12-17, main at `7fba98d`)

| Fact | Where |
| --- | --- |
| The left panel clips what does not fit and nothing in it scrolls. On a 1536 x 649 window two of 23 things can be reached and none of the other places. | `#sidebar { overflow: hidden }`, `public/styles/app.css` |
| The place's name has a menu's arrow and opens a tab. A switch replaces the address, so Back leaves the editor. | `#toolbar-project`, `selectActiveProject`, `src/viewer/viewer.ts` |
| Rooms are three levels down in the right panel. A click folds the row. Going to a room exists only in the phone's 3D view, for rooms that are lined up. | `renderItemsPanel`, `pickHomeRoom` |
| The same dots are Hit points in the View menu, Point cloud in Layers and Cloud on the button over the view. | `viewer.html` |
| With both panels open the 3D view is 52% of a laptop's window, and cards and buttons cover 22% of it. | measured on sample homes |
| A link that can only look opens every control. Saving is refused by the server, after the fact. | `GET /worlds/<slug>/share` |
| The editor has three blocks of styles, each overriding the one before, and the mint the redesign retired. | `public/styles/app.css` |

## The owner's decisions (2026-12-17)

1. One left panel with the plan, and a right panel only while something is picked.
2. The dots keep each scan's own colours, as on the phone. Show offers Colour by height.
3. Edits save themselves, with Undo, in place of nine Save buttons. It is the last ticket, because it changes when
   things are written to the server. Until then one Save in the top bar, beside Undo, does the work of all nine.
4. One Remove. Hide Object and Delete save the same patch.
5. The page is called Companion Scan Editor.

What a ticket replaces goes in the same ticket: the old controls, their styles and the retired mint.

## Rules for every ticket

- Everything that can be done in the editor today can still be done. From 0004 on a test holds the list of today's
  controls, taken from the running page.
- Nothing changes on the server, in its data or in what a phone uploads. 0009 is the exception: the server's Undo takes an
  edit of a matched thing too.
- The phone app's 3D view is the same page (`viewer.html`), so each ticket runs the phone's browser tests too.
- Words come from the phone app's vocabulary (`src/ui/fp/*-copy.ts`), and its parts are reused before new ones are made.
- Each ticket has a browser test at 1280 x 600, 1536 x 649 and 1920 x 1080 that reaches its controls with the wheel and
  with Tab.

## Tickets

| # | Ticket | Needs | Status |
|---|---|---|---|
| 0001 | [The left panel scrolls, the place's name opens the places, Back works](0001-reach-and-places.md) | none | merged, #498 |
| 0002 | [Go to a room: from the list, the view or the address](0002-go-to-a-room.md) | 0001 | merged, #499 |
| 0003 | [A calm first view](0003-calm-first-view.md) | 0002 | merged, #500 |
| 0004 | [The left panel: the plan, Rooms, Things, Scans, Photos and Notes; the rail](0004-the-left-panel.md) | 0003 | merged, #501 |
| 0005 | [The right panel for what is picked; Move, Line up, a photo](0005-the-right-panel.md) | 0004 | merged, #502 |
| 0006 | [One row of tools, Show and the top bar's menus](0006-one-row-of-tools.md) | 0005 | merged, #503 |
| 0007 | [One block of styles, on the redesign's tokens](0007-one-block-of-styles.md) | 0006 | built |
| 0008 | [A link that can only look, or comment, says so](0008-links-that-can-only-look.md) | 0007 | built |
| 0009 | [Edits save themselves, with Undo](0009-edits-that-save-themselves.md) | 0005, 0008 | built |

Each one's file is written before its work starts, from the code as it is then.
