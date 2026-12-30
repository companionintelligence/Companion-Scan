/**
 * The live feed's room, which the phone (./broadcaster.ts) and the editor (../viewer/livefeed.ts) have to name the same
 * way: the server's relay joins the two only in one room, and a phone streaming anywhere else leaves the editor on
 * "Waiting for phone…" with no error (tests/unit/node/live_room.test.ts).
 *
 * Both follow the rule that picks the world an editor page opens (worldSlugFrom): the page's `?world=`, else the Place's
 * world `project-<projectId>`, else `default`. The room is only a meeting point. It is not where a scan is saved.
 */
import { worldSlugFrom } from '../viewer/world-rules.ts'

/** The phone's room: worldSlugFrom, with the Place the walk files into standing for `?project=`. */
export function walkLiveRoom(search: string, placeId: string | null | undefined): string {
  const query = new URLSearchParams(search)
  if (placeId) query.set('project', placeId)
  return worldSlugFrom(`?${query}`)
}

/**
 * The editor's room: the page's `?world=`, else the world it shows, else worldSlugFrom's. A page that names no world
 * shows the Place it opened on or switched to (the Mac app's start page opens on the newest scan's Place), and waits
 * where a phone walking that Place streams.
 */
export function editorLiveRoom(search: string, shownWorld: string | null | undefined): string {
  return new URLSearchParams(search).get('world') || shownWorld || worldSlugFrom(search)
}
