/**
 * Back with Ask Companion open closes the panel, the way it closes a sheet, before it reaches the walk's own
 * Leave this scan?.
 *
 * The rules are `companionBack` (src/agents/scene-companion-back.ts) on the page's real back stack with a fake
 * history. `src/agents/scene-companion.ts` imports its CSS and builds its panel from markup, so it can't be loaded here.
 * The "source shape:" tests at the end hold the part a rename silently breaks: the panel takes its layer when it shows
 * and closes through it, and the walk hands it the page's stack while the editor hands it none.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scene_companion_back.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { companionBack } from '../../../src/agents/scene-companion-back.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { FakeHistory } from '../../support/fake-dom.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A walk: the page's stack with the walk's own entry under every layer, which asks Leave this scan? on Back. */
function walk() {
  const history = new FakeHistory()
  const stack = createBackStack(history, history)
  const asked: string[] = []
  const guard = stack.push({ close: () => {}, ask: () => { asked.push('Leave this scan?'); return false } })
  let shown = false
  let hides = 0
  // Like the panel's own hide: nothing to do once it is hidden.
  const panel = companionBack(stack, () => {
    if (!shown) return
    shown = false
    hides += 1
  })
  return {
    history, stack, asked, guard, panel,
    open() {
      shown = true
      panel.opened()
    },
    get shown() { return shown },
    get hides() { return hides },
  }
}

async function back(history: FakeHistory): Promise<void> {
  history.back()
  history.flush()
  await settle()
  history.flush()
}

test('Back with Ask Companion open closes the panel and leaves the walk alone', async () => {
  const w = walk()
  w.open()
  assert.equal(w.history.depth, 2, 'the walk\'s entry, and the panel\'s')
  await back(w.history)
  assert.equal(w.shown, false, 'Back closes the panel')
  assert.deepEqual(w.asked, [], 'and does not ask Leave this scan?')
  assert.equal(w.guard.open, true)
  assert.equal(w.history.depth, 1)
  await back(w.history)
  assert.deepEqual(w.asked, ['Leave this scan?'], 'the next Back reaches the walk')
  assert.equal(w.hides, 1)
})

test('the panel\'s own Close takes its entry off the history, so the next Back asks', async () => {
  const w = walk()
  w.open()
  w.panel.close()
  assert.equal(w.shown, false)
  w.history.flush()
  assert.equal(w.history.depth, 1)
  assert.equal(w.stack.depth, 1)
  await back(w.history)
  assert.deepEqual(w.asked, ['Leave this scan?'], 'no Back is spent on a closed panel')
})

test('opened again, the panel takes a new entry and Back closes it again', async () => {
  const w = walk()
  w.open()
  await back(w.history)
  w.open()
  assert.equal(w.history.depth, 2)
  w.open()
  assert.equal(w.stack.depth, 2, 'opening an open panel adds nothing')
  await back(w.history)
  assert.equal(w.shown, false)
  assert.deepEqual(w.asked, [])
  assert.equal(w.hides, 2)
})

test('a sheet opened over the panel stays when the panel closes under it, and the walk\'s end clears both', async () => {
  const w = walk()
  w.open()
  const closed: string[] = []
  const finish = w.stack.push({ close: () => closed.push('Finish') })
  // The walk closes the panel when Save room starts, with the Finish sheet over it.
  w.panel.close()
  assert.equal(w.shown, false)
  assert.equal(finish.open, true, 'the sheet over the panel stays up')
  w.history.flush()
  assert.equal(w.history.depth, 3, 'nothing stepped back under the sheet')
  const cleared = w.stack.clear()
  w.history.flush()
  await cleared
  assert.deepEqual(closed, ['Finish'])
  assert.equal(w.stack.depth, 0)
  assert.equal(w.history.depth, 0)
})

test('with no stack (the editor\'s panel) closing only hides, as before', () => {
  let hides = 0
  const panel = companionBack(undefined, () => { hides += 1 })
  panel.opened()
  panel.close()
  assert.equal(hides, 1)
})

test('source shape: the panel takes its layer when it shows and closes through it', () => {
  const companion = read('src/agents/scene-companion.ts')
  assert.match(companion, /import \{ companionBack \} from '\.\/scene-companion-back\.ts'/)
  assert.match(companion, /const back = companionBack\(stack, hide\)/)
  assert.match(companion, /function close\(\) \{\n\s+back\.close\(\)\n\s+\}\n\s+function hide\(\) \{/)
  assert.match(companion, /panel\.hidden = false\n\s+back\.opened\(\)/, 'the layer is taken when the panel shows')
  assert.match(companion, /dismiss\.onclick = close\n/)
  assert.match(companion, /addEventListener\('pagehide', \(\) => \{ hide\(\); reset\(\) \}/, 'leaving the page only hides the panel')
})

test('source shape: the walk hands the panel the page\'s stack and the editor hands it none', () => {
  const main = read('src/main.ts')
  assert.match(main, /walkCompanion = mountSceneCompanion\(\{\n\s+host, surface: 'scanner', stack: backStack\(\),\n/)
  const viewer = read('src/viewer/viewer.ts')
  const from = viewer.indexOf('editorCompanion = mountSceneCompanion({')
  assert.ok(from > 0)
  const call = viewer.slice(from, viewer.indexOf('\n  })\n', from))
  assert.match(call, /host, surface: 'editor',/)
  assert.doesNotMatch(call, /\bstack\b/, 'the editor keeps its panel off the page\'s history')
})
