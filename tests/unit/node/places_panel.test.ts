/**
 * What the editor's Places panel (src/viewer/places.ts) says when a merge or a move was not done. It used to draw itself again
 * and say nothing, so "ask for the merge again to finish" reached nobody. The panel itself, on a stand-in page.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/places_panel.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ASSIGN_NEEDS_CONNECTION, MERGE_NEEDS_CONNECTION } from '../../../src/viewer/frame-mismatch.ts'
import { PlacesPanel } from '../../../src/viewer/places.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

/** What the person reads after a press of the button `action`, answered with `answer` (null: no answer). */
async function said(action: 'merge' | 'assign', answer: Response | null): Promise<string[]> {
  const words: string[] = []
  const press = new Map<string, () => Promise<void>>()
  const element = () => ({
    appendChild(): void {},
    querySelector: (selector: string) => ({ addEventListener: (_type: string, listener: () => Promise<void>) => { press.set(selector, listener) } }),
  })
  Object.assign(globalThis, {
    document: { createElement: element },
    alert: (text: string) => { words.push(text) },
    confirm: () => false,
    prompt: () => 'shed',
    fetch: async (_url: string, init?: RequestInit) => {
      if (!init) return Response.json([{ projectId: 'home', name: 'Home', floors: [] }])
      if (!answer) throw new TypeError('Failed to fetch')
      return answer
    },
  })
  const panel = new PlacesPanel(element() as unknown as HTMLElement, (path) => path, () => ({ scanId: 's1' }) as ScanManifest, () => {})
  await panel.render()
  await press.get(`[data-action="${action}"]`)!()
  return words
}

for (const [action, needsConnection] of [['merge', MERGE_NEEDS_CONNECTION], ['assign', ASSIGN_NEEDS_CONNECTION]] as const) {
  test(`a press of ${action} that the server did not carry out says why, in the server's words`, async () => {
    const words = 'The Places were merged, but not every scan could be checked and moved. Ask for the merge again to finish.'
    assert.deepEqual(await said(action, Response.json({ error: words }, { status: 500 })), [words])
    assert.deepEqual(await said(action, new Response('<html>', { status: 502 })), ['The server answered 502.'])
    assert.deepEqual(await said(action, null), [needsConnection])
    assert.deepEqual(await said(action, new Response('404 page not found', { status: 404 })), [needsConnection], 'a proxy, while the Scan app restarts')
    assert.deepEqual(await said(action, Response.json({ ok: true })), [])
    assert.deepEqual(await said(action, Response.json({ code: 'frame-mismatch', error: 'They would not line up.' }, { status: 409 })), [], 'they were asked about it and said no')
  })
}
