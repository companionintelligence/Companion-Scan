/**
 * A tag edited or deleted on the phone after its scan went up reaches that scan too (TAM-5, src/scene/uploaded-tags.ts):
 * which scans this device uploaded and the tags each holds, what an edit changed, and the requests that carry it. The
 * route that stores each request is in tests/unit/server/tag_crud_routes.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/uploaded_tags.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldedTagScans, keptFactsLine, MAX_REMEMBERED_SCANS, sendTagEdit, tagEditOf, UploadedTags, type TagEditSender } from '../../../src/scene/uploaded-tags.ts'
import { DELETE_TAG_CONFIRM } from '../../../src/ui/detection-facts.ts'

const KEY = 'test-uploaded-tags'
const SOFA = '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e'
const LAMP = '0b1c2d3e-4f50-4617-8899-aabbccddeeff'

/** The part of localStorage the record uses, held in memory. */
function memoryStorage(initial: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> & { data: Record<string, string> } {
  const data = { ...initial }
  return {
    data,
    getItem: (key) => (key in data ? data[key]! : null),
    setItem: (key, value) => {
      data[key] = value
    },
  }
}

test('each scan this device uploaded is kept with the tags it holds, newest first, and a reload reads it back', () => {
  const storage = memoryStorage()
  const tags = new UploadedTags(storage, KEY)
  tags.record('walk-autosave-1.glb', [SOFA], 1)
  tags.record('walk-end.glb', [SOFA, LAMP, SOFA, 'not an id!'], 2)
  assert.deepEqual(tags.scansHolding(SOFA), ['walk-end.glb', 'walk-autosave-1.glb'])
  assert.deepEqual(tags.scansHolding(LAMP), ['walk-end.glb'])
  const reloaded = new UploadedTags(storage, KEY)
  assert.deepEqual(reloaded.scansHolding(SOFA), ['walk-end.glb', 'walk-autosave-1.glb'])
  assert.deepEqual(JSON.parse(storage.data[KEY]!)[1], { filename: 'walk-end.glb', objectIds: [SOFA, LAMP], at: 2 })
})

test('a scan sent again under the same name replaces its record, and one with no tags is not kept', () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  tags.record('scan.glb', [SOFA], 1)
  tags.record('scan.glb', [LAMP], 2)
  assert.deepEqual(tags.scansHolding(SOFA), [])
  assert.deepEqual(tags.scansHolding(LAMP), ['scan.glb'])
  tags.record('scan.glb', [], 3)
  assert.deepEqual(tags.scansHolding(LAMP), [])
})

test('only the newest MAX_REMEMBERED_SCANS scans are kept', () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  for (let i = 0; i <= MAX_REMEMBERED_SCANS; i++) tags.record(`scan-${i}.glb`, [SOFA], i)
  const held = tags.scansHolding(SOFA)
  assert.equal(held.length, MAX_REMEMBERED_SCANS)
  assert.equal(held.includes('scan-0.glb'), false)
  assert.equal(held[0], `scan-${MAX_REMEMBERED_SCANS}.glb`)
})

test('an unreadable or blocked storage is a list of none, and the page still works without it', () => {
  assert.deepEqual(new UploadedTags(memoryStorage({ [KEY]: '{not json' }), KEY).scansHolding(SOFA), [])
  assert.deepEqual(new UploadedTags(memoryStorage({ [KEY]: '{"a":1}' }), KEY).scansHolding(SOFA), [])
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }
  const tags = new UploadedTags(full, KEY)
  tags.record('scan.glb', [SOFA])
  assert.deepEqual(tags.scansHolding(SOFA), ['scan.glb'])
  const none = new UploadedTags(null, KEY)
  none.record('scan.glb', [SOFA])
  assert.deepEqual(none.scansHolding(SOFA), ['scan.glb'])
})

test('an edit sends what the store kept changing: a new label, a new description, and each fact by key', () => {
  const before = { label: 'sofa', description: 'A grey sofa.', facts: { brand: 'Acme', colors: ['grey'] } }
  assert.deepEqual(tagEditOf(before, { ...before, label: 'Couch' }), { label: 'Couch' })
  assert.deepEqual(tagEditOf(before, { ...before, description: 'A green sofa.' }), { description: 'A green sofa.' })
  assert.deepEqual(
    tagEditOf(before, { ...before, facts: { colors: ['grey', 'blue'], massG: 40_000 } }),
    { facts: { brand: null, colors: ['grey', 'blue'], massG: 40_000 } },
  )
  assert.equal(tagEditOf(before, { ...before, facts: { brand: 'Acme', colors: ['grey'] } }), null)
})

test('an emptied label or description is not sent: a patch cannot say "empty", and the scan keeps its own', () => {
  const before = { label: 'sofa', description: 'A grey sofa.' }
  assert.equal(tagEditOf(before, { ...before, label: '  ' }), null)
  assert.equal(tagEditOf(before, { ...before, description: '' }), null)
  assert.equal(tagEditOf(before, { ...before, description: ' \n ' }), null)
})

interface Sent {
  filename: string
  body: unknown
}

/** A reply as POST /scans/:filename/tag-edits gives it: a status, and a refusal's code or the facts a scan kept. */
type Answer = number | Error | { status: number; code?: string; kept?: string[] }

function sender(status: (filename: string) => Answer): TagEditSender & { sent: Sent[] } {
  const sent: Sent[] = []
  return {
    sent,
    post: async (filename, body) => {
      sent.push({ filename, body: JSON.parse(body) })
      const answer = status(filename)
      if (answer instanceof Error) throw answer
      const { status: code, ...rest } = typeof answer === 'number' ? { status: answer } : answer
      return new Response(JSON.stringify({ ok: code < 400, ...rest }), { status: code })
    },
  }
}

test('an edit goes to every uploaded scan that holds the tag, named by its objectId', async () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  tags.record('walk-autosave-1.glb', [SOFA], 1)
  tags.record('walk-end.glb', [SOFA, LAMP], 2)
  tags.record('kitchen.glb', [LAMP], 3)
  const to = sender(() => 200)
  const result = await sendTagEdit(to, tags, SOFA, { label: 'Couch' })
  assert.deepEqual(result, { sent: ['walk-end.glb', 'walk-autosave-1.glb'], failed: [], kept: [] })
  assert.deepEqual(to.sent, [
    { filename: 'walk-end.glb', body: { objectId: SOFA, label: 'Couch' } },
    { filename: 'walk-autosave-1.glb', body: { objectId: SOFA, label: 'Couch' } },
  ])
})

test('a folded duplicate is hidden only in the scans that also hold the tag that took it in', async () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  tags.record('lamp-only.glb', [LAMP], 1)
  tags.record('both.glb', [SOFA, LAMP], 2)
  tags.record('sofa-only.glb', [SOFA], 3)
  assert.deepEqual(foldedTagScans(tags, LAMP, SOFA), ['both.glb'])
  assert.deepEqual(foldedTagScans(tags, LAMP, undefined), [], 'never every scan the folded tag is in')
  const to = sender(() => 200)
  await sendTagEdit(to, tags, LAMP, { visible: false }, foldedTagScans(tags, LAMP, SOFA))
  assert.deepEqual(to.sent, [{ filename: 'both.glb', body: { objectId: LAMP, visible: false } }])
  // Nothing to hide in: no request at all, not one to every scan.
  await sendTagEdit(to, tags, LAMP, { visible: false }, [])
  assert.equal(to.sent.length, 1)
})

test('a deleted tag is sent as hidden, the editor\'s Delete', async () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  tags.record('scan.glb', [SOFA], 1)
  const to = sender(() => 200)
  await sendTagEdit(to, tags, SOFA, { visible: false })
  assert.deepEqual(to.sent, [{ filename: 'scan.glb', body: { objectId: SOFA, visible: false } }])
})

test('a scan that is gone or no longer holds the tag is not asked again; any other failure keeps it for the next edit', async () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  tags.record('deleted.glb', [SOFA], 1)
  tags.record('retagged.glb', [SOFA], 2)
  tags.record('offline.glb', [SOFA], 3)
  tags.record('busy.glb', [SOFA], 4)
  tags.record('placeless.glb', [SOFA], 5)
  tags.record('no-world.glb', [SOFA], 6)
  const to = sender((filename) => {
    switch (filename) {
      case 'deleted.glb': return { status: 404, code: 'scan-not-found' }
      case 'retagged.glb': return { status: 404, code: 'tag-not-in-scan' }
      case 'busy.glb': return 503
      // Not in its Place yet, or its Place's world not written yet (a 404 with no code): it may be later.
      case 'placeless.glb': return { status: 404, code: 'scan-not-in-place' }
      case 'no-world.glb': return 404
      default: return new TypeError('Failed to fetch')
    }
  })
  const result = await sendTagEdit(to, tags, SOFA, { label: 'Couch' })
  assert.deepEqual(result, { sent: [], failed: ['no-world.glb', 'placeless.glb', 'busy.glb', 'offline.glb', 'retagged.glb', 'deleted.glb'], kept: [] })
  assert.deepEqual(tags.scansHolding(SOFA), ['no-world.glb', 'placeless.glb', 'busy.glb', 'offline.glb'])
})

test('a cleared fact the scan went up with is kept there, and the person is told so, not that it was saved (TAM-5)', async () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  tags.record('walk-autosave-1.glb', [SOFA], 1)
  tags.record('walk-end.glb', [SOFA], 2)
  // The End scan took the rename and kept the brand; the autosave had only the brand to change, and kept it.
  const to = sender((filename) => (filename === 'walk-end.glb'
    ? { status: 200, kept: ['brand'] }
    : { status: 409, code: 'fact-in-scan', kept: ['brand', 'model'] }))
  const result = await sendTagEdit(to, tags, SOFA, { label: 'Couch', facts: { brand: null, model: null } })
  assert.deepEqual(result, { sent: ['walk-end.glb'], failed: [], kept: ['brand', 'model'] })
  assert.deepEqual(tags.scansHolding(SOFA), ['walk-end.glb', 'walk-autosave-1.glb'], 'both still hold the tag')
  assert.equal(keptFactsLine(result.kept, true),
    'Tag change saved to the uploaded scan, which keeps the brand and model it went up with: a fact cannot be taken out of a scan once it is uploaded.')
  assert.match(keptFactsLine(['brand', 'model', 'colors'], false), /^Tag changed on this phone\. The uploaded scan keeps the brand, model and colours it went up with/)
})

test('the delete question says the tag also goes from the scans it already went up in', () => {
  assert.match(DELETE_TAG_CONFIRM, /from this phone, from the scans it already went up in, and from the next export/)
})

test('a tag without an objectId (one made before ids were stable) sends nothing', async () => {
  const tags = new UploadedTags(memoryStorage(), KEY)
  tags.record('scan.glb', [SOFA], 1)
  const to = sender(() => 200)
  assert.deepEqual(await sendTagEdit(to, tags, undefined, { label: 'Couch' }), { sent: [], failed: [], kept: [] })
  assert.deepEqual(await sendTagEdit(to, tags, 'not an id!', { label: 'Couch' }), { sent: [], failed: [], kept: [] })
  assert.deepEqual(to.sent, [])
})
