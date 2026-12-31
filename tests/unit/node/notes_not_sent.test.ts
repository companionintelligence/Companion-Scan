/**
 * A note added in the editor while the server can't be reached. The service worker holds it and answers the POST itself
 * with a 202 (public/sw.js `networkOrQueue`). The editor used to add that reply to the list as if it were the note: an
 * empty row, or next to a note of the server's a sort that threw ("Cannot read properties of undefined (reading
 * 'localeCompare')"), so the note never showed. Now the note shows at once with its words, marked "Not sent yet", until
 * the worker says the server has it (src/viewer/notes-not-sent.ts).
 *
 * viewer.ts touches the DOM when it loads, so its functions are read from the source and run with stand-ins, as
 * picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/notes_not_sent.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { QUEUED_OFFLINE_HEADER } from '../../../src/shared/offline-queue.ts'
import { lostWriteText, unstalled } from '../../../src/ui/queue-notice.ts'
import { refusalError } from '../../../src/viewer/guided-workflow.ts'
import { heldNoteId, NOT_ADDED, NOT_SENT_YET, NotesNotSent } from '../../../src/viewer/notes-not-sent.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
const SW = readFileSync(new URL('../../../public/sw.js', import.meta.url), 'utf8')

/** A top-level function of viewer.ts with its types stripped, from its `function` line to the brace at column 0. */
function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** The worker's answer to a note it held, as public/sw.js writes it. */
function held(queueId: string): Response {
  return new Response(JSON.stringify({ ok: false, queuedOffline: true, queueId, message: 'Saved offline and will retry when the network returns.' }), {
    status: 202,
    headers: { 'Content-Type': 'application/json', [QUEUED_OFFLINE_HEADER]: '1' },
  })
}

const serverNote = (body: string, createdAt: string) => ({ commentId: `comment-${createdAt}`, worldId: 'w1', body, actorId: 'local', actorRole: 'local', createdAt })

/**
 * The editor's Notes tab on a place whose notes are `comments`: addReviewComment, panelNotes and takeHeldNote from
 * viewer.ts. Each request the page makes is answered by the next of `answers`, which can be made as it is asked for.
 */
function notesTab(comments: unknown[], answers: Array<Response | (() => Promise<Response>)>) {
  const elements: Record<string, { value?: string; textContent?: string; disabled?: boolean; focus?: () => void }> = {
    'review-comment-input': { value: '', focus() {} },
    'review-comment-status': { textContent: '' },
    'review-comment-submit': { disabled: false },
  }
  const asked: string[] = []
  const said: string[] = []
  const world = { shareSlug: 'project-home', comments, scans: [] }
  let redrawn = 0
  let worker: ((event: { data: unknown }) => void) | null = null
  const tab = new Function(
    'navigator', 'document', 'world', 'fetch', 'withAccessToken', 'NO_ROOM_ID', 'ROOM_COPY', 'refreshPanel', 'errorMessage', 'refusalError',
    'notesNotSent', 'heldNoteId', 'NOT_SENT_YET', 'scanWhen', 'setText', 'lostWriteText', 'unstalled', 'say',
    `let homePicked = null, selectedScanId = null
    const pickedPage = () => null, inRoomHere = () => false
    ${viewerFunction('addReviewComment')}
    ${viewerFunction('panelNotes')}
    ${viewerFunction('takeHeldNote')}
    ${workerListener()}
    return { addReviewComment, panelNotes, openRoom(id) { homePicked = id } }`,
  )(
    { serviceWorker: { addEventListener: (type: string, listener: (event: { data: unknown }) => void) => { if (type === 'message') worker = listener } } },
    { getElementById: (id: string) => elements[id] ?? null }, world,
    async (path: string, init?: { method?: string }) => {
      asked.push(`${init?.method ?? 'GET'} ${path}`)
      const answer = answers.shift() ?? Response.error()
      return typeof answer === 'function' ? await answer() : answer
    },
    (path: string) => path, '__no_room__', { noNote: 'Write a note first.' }, () => { redrawn++ }, (error: Error) => error.message, refusalError,
    new NotesNotSent(), heldNoteId, NOT_SENT_YET,
    (at: number) => `at ${new Date(at).toISOString().slice(11, 16)}`,
    (id: string, words: string) => { elements[id]!.textContent = words },
    lostWriteText, unstalled, (toast: { message: string }) => { said.push(toast.message) },
  ) as { addReviewComment(): Promise<void>; panelNotes(): Array<{ body: string; who: string }>; openRoom(id: string | null): void }
  const write = async (words: string) => {
    elements['review-comment-input']!.value = words
    await tab.addReviewComment()
  }
  /** A message from the service worker as public/sw.js posts it, with the requests it leads to answered. */
  const fromWorker = async (data: unknown) => {
    assert.ok(worker, 'viewer.ts listens to the worker')
    worker({ data })
    for (let turn = 0; turn < 10; turn++) await new Promise((done) => setImmediate(done))
  }
  return { tab, write, fromWorker, elements, world, asked, said, redrawn: () => redrawn }
}

/** The listener viewer.ts gives the service worker for its messages, as a statement. */
function workerListener(): string {
  const from = VIEWER.indexOf("\nnavigator.serviceWorker?.addEventListener('message'")
  assert.notEqual(from, -1, 'viewer.ts listens to the worker')
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n})\n', from) + 4))
}

test('the worker\'s reply to a held note names it; the notes it holds are kept per place, newest first', async () => {
  assert.equal(await heldNoteId(held('1798050000000-worlds-abc')), '1798050000000-worlds-abc')
  const saved = new Response(JSON.stringify({ commentId: 'comment-1', body: 'Saved' }), { status: 201, headers: { 'Content-Type': 'application/json' } })
  assert.equal(await heldNoteId(saved), null, 'a reply from the server')
  assert.equal(saved.bodyUsed, false, 'left for the editor to read')
  const old = new Response(JSON.stringify({ ok: false, queuedOffline: true }), { status: 202, headers: { [QUEUED_OFFLINE_HEADER]: '1' } })
  assert.equal(await heldNoteId(old), '', 'a held reply with no id')
  const notes = new NotesNotSent()
  notes.add({ queueId: 'q1', place: 'project-home', body: 'Written offline' })
  notes.add({ queueId: 'q2', place: 'project-home', body: 'Second note, offline' })
  notes.add({ queueId: 'q3', place: 'project-other', body: 'Elsewhere' })
  assert.deepEqual(notes.of('project-home').map((note) => note.body), ['Second note, offline', 'Written offline'])
  assert.equal(notes.take('q1')?.body, 'Written offline')
  assert.equal(notes.take('q1'), null, 'taken once')
  assert.deepEqual(notes.of('project-home').map((note) => note.queueId), ['q2'])
})

test('a note written offline in a place with no notes shows at once with its words, marked not sent yet', async () => {
  const notes = notesTab([], [held('q1')])
  await notes.write('Written offline')
  assert.deepEqual(notes.tab.panelNotes(), [{ body: 'Written offline', who: NOT_SENT_YET }])
  assert.equal(notes.elements['review-comment-input']!.value, '', 'the box is ready for the next note')
  assert.equal(notes.elements['review-comment-status']!.textContent, '')
  assert.deepEqual(notes.world.comments, [], 'the worker\'s reply is not taken for the note')
})

test('next to a note the server has, a second note written offline shows first and nothing throws', async () => {
  const notes = notesTab([serverNote('Written offline', '2026-12-23T12:19:00.000Z')], [held('q2')])
  await notes.write('Second note, offline')
  assert.deepEqual(notes.tab.panelNotes(), [
    { body: 'Second note, offline', who: NOT_SENT_YET },
    { body: 'Written offline', who: 'at 12:19' },
  ])
})

test('once the worker has sent it, the place\'s notes are read again and the mark goes', async () => {
  const sent = serverNote('Written offline', '2026-12-23T12:19:00.000Z')
  const notes = notesTab([], [held('q1'), new Response(JSON.stringify([sent]), { status: 200 })])
  await notes.write('Written offline')
  // Another request the worker held, such as a move, says nothing of the note.
  await notes.fromWorker({ type: 'offline-flushed', queueId: 'q-move', ok: true, status: 200 })
  assert.deepEqual(notes.tab.panelNotes(), [{ body: 'Written offline', who: NOT_SENT_YET }])
  const before = notes.redrawn()
  await notes.fromWorker({ type: 'offline-flushed', queueId: 'q1', ok: true, status: 201 })
  assert.deepEqual(notes.asked, ['POST /worlds/project-home/comments', 'GET /worlds/project-home/comments'])
  assert.deepEqual(notes.world.comments, [sent])
  assert.deepEqual(notes.tab.panelNotes(), [{ body: 'Written offline', who: 'at 12:19' }])
  assert.ok(notes.redrawn() > before, 'the panel is drawn again')
})

test('a held note the server refused for good puts its words back in an empty box and says so', async () => {
  const notes = notesTab([], [held('q1')])
  await notes.write('Written offline')
  await notes.fromWorker({ type: 'offline-rejected', queueId: 'q1', status: 403, message: 'The server rejected a queued upload (403).' })
  assert.deepEqual(notes.tab.panelNotes(), [])
  assert.equal(notes.elements['review-comment-input']!.value, 'Written offline')
  assert.equal(notes.elements['review-comment-status']!.textContent, 'The note wasn\'t added: the server refused it.')
  assert.deepEqual(notes.asked, ['POST /worlds/project-home/comments'], 'nothing to read again')
})

/** What public/sw.js posts when it makes room in the full queue. */
const dropped = (...ids: string[]) => ({
  type: 'offline-dropped', count: ids.length, expired: 0, evicted: ids.length, ids, message: 'Dropped 1 editor change — the offline queue is full.',
})

test('a note the full queue lets go of puts its words back in an empty box and says why, and the editor says what was dropped', async () => {
  // One that had failed its tries waits under a longer id (public/sw.js STALLED_SUFFIX).
  for (const id of ['1798050000000-world-abc', '1798050000000-world-abc_stalled']) {
    const notes = notesTab([], [held('1798050000000-world-abc')])
    await notes.write('Written offline')
    await notes.fromWorker(dropped('1798040000000-scan-xyz', id))
    assert.deepEqual(notes.tab.panelNotes(), [], id)
    assert.equal(notes.elements['review-comment-input']!.value, 'Written offline')
    assert.equal(notes.elements['review-comment-status']!.textContent, 'The note wasn\'t added: too many changes are waiting to be sent.')
    assert.deepEqual(notes.said, ['Dropped 1 editor change — the offline queue is full.'])
    assert.equal(notes.asked.length, 1, 'nothing to read again')
  }
})

test('a note let go of for the one being added stays in the list with its words, marked as not added', async () => {
  // The worker makes room, and says so, before it answers for the new note, whose words are still in the box.
  const notes = notesTab([], [held('q1'), async () => { await notes.fromWorker(dropped('q1')); return held('q2') }])
  await notes.write('The first of many')
  await notes.write('One too many')
  assert.deepEqual(notes.tab.panelNotes(), [{ body: 'One too many', who: NOT_SENT_YET }, { body: 'The first of many', who: NOT_ADDED }])
  assert.equal(notes.elements['review-comment-input']!.value, '')
  assert.equal(notes.said.length, 1)
})

test('a note lost while another place is open waits in its own place\'s list, and the open place\'s box is left alone', async () => {
  for (const message of [dropped('q1'), { type: 'offline-rejected', queueId: 'q1', status: 403, message: 'The server rejected a queued upload (403).' }]) {
    const notes = notesTab([], [held('q1')])
    await notes.write('Written offline')
    notes.world.shareSlug = 'project-other'
    await notes.fromWorker(message)
    assert.deepEqual(notes.tab.panelNotes(), [])
    assert.deepEqual([notes.elements['review-comment-input']!.value, notes.elements['review-comment-status']!.textContent], ['', ''])
    notes.world.shareSlug = 'project-home'
    assert.deepEqual(notes.tab.panelNotes(), [{ body: 'Written offline', who: NOT_ADDED }])
  }
})

test('a note lost while another room is open stays in the list of its own, because Add stores a note under the open room', async () => {
  for (const [written, open] of [['kitchen', 'bedroom'], ['kitchen', null], [null, 'bedroom']] as const) {
    const notes = notesTab([], [held('q1'), held('q2')])
    notes.tab.openRoom(written)
    await notes.write('The tap drips')
    notes.tab.openRoom(open)
    await notes.fromWorker(dropped('q1'))
    assert.equal(notes.elements['review-comment-input']!.value, '', `written in ${written}, ${open} open`)
    notes.tab.openRoom(written)
    assert.deepEqual(notes.tab.panelNotes(), [{ body: 'The tap drips', who: NOT_ADDED }])
    // Back where it was written, the words of the next one do go in the box.
    await notes.write('And the window sticks')
    await notes.fromWorker(dropped('q2'))
    assert.equal(notes.elements['review-comment-input']!.value, 'And the window sticks')
  }
})

test('any other held write that was refused or dropped is said in the editor, which has no status line; one that was sent is not', async () => {
  const notes = notesTab([], [held('q1')])
  await notes.write('Written offline')
  await notes.fromWorker({ type: 'offline-rejected', queueId: 'q-move', status: 409, message: 'The server rejected a queued upload (409) — it could not be saved.' })
  // A worker from before the message named what it dropped.
  await notes.fromWorker({ type: 'offline-dropped', count: 1, expired: 0, evicted: 1, message: 'Dropped 1 scan upload — the offline queue is full.' })
  await notes.fromWorker({ type: 'offline-flushed', queueId: 'q-move', ok: true, status: 200 })
  assert.deepEqual(notes.said, ['The server rejected a queued upload (409) — it could not be saved.', 'Dropped 1 scan upload — the offline queue is full.'])
  assert.deepEqual(notes.tab.panelNotes(), [{ body: 'Written offline', who: NOT_SENT_YET }], 'the note still waits')
})

test('a note the server takes at once is listed as the server wrote it, as before', async () => {
  const saved = serverNote('Check the window latch', '2026-12-23T12:30:00.000Z')
  const notes = notesTab([], [new Response(JSON.stringify(saved), { status: 201, headers: { 'Content-Type': 'application/json' } })])
  await notes.write('Check the window latch')
  assert.deepEqual(notes.world.comments, [saved])
  assert.deepEqual(notes.tab.panelNotes(), [{ body: 'Check the window latch', who: 'at 12:30' }])
})

test('source shape: the worker\'s messages name the held request, as the editor reads them', () => {
  // public/sw.js is a classic script, so these are its literals: the id rides on the reply and on both messages.
  assert.match(SW, /type: 'offline-flushed', queueId: item\.id/)
  assert.match(SW, /type: 'offline-rejected',\n\s+queueId: item\.id/)
  assert.match(SW, /queuedOffline: true,\n\s+queueId,/)
})
