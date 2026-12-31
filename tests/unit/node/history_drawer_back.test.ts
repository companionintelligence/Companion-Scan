/**
 * Back closes Past scans, the history drawer, the way it closes Scan's other sheets (K-762, Companion-Scan#962).
 *
 * The drawer is `SessionHistory` (src/ui/history.ts) on a stand-in document, with the page's real back stack
 * (src/ui/fp/back-stack.ts) over a fake history. Android's Back reaches the stack as `stack.back()`
 * (`handleBackButton`), so a Back here is `stack.back()` and the popstate it brings.
 *
 * `SessionHistory` declares its dependencies as constructor parameter properties, which Node's strip-only loader cannot
 * run, so a load hook compiles that one file with the TypeScript compiler, as wp-ar-run-views.test.ts does.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/history_drawer_back.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { createBackStack, type BackStack } from '../../../src/ui/fp/back-stack.ts'
import { asDocument, FakeDocument, FakeHistory, type FakeElement } from '../../support/fake-dom.ts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      const missing = (error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND'
      if (missing && /^\.{1,2}\//.test(specifier) && !/\.[a-z]+$/.test(specifier)) return nextResolve(`${specifier}.ts`, context)
      throw error
    }
  },
  load(url, context, nextLoad) {
    if (/\/src\/ui\/history\.ts$/.test(url)) {
      const source = readFileSync(fileURLToPath(url), 'utf8')
      const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
      return { format: 'module', source: ts.transpileModule(source, { fileName: url, compilerOptions }).outputText, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const { SessionHistory } = await import('../../../src/ui/history.ts')
type Store = ConstructorParameters<typeof SessionHistory>[0]

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Home with Past scans mounted: the drawer's elements on a stand-in page, and the page's stack over a fake history. */
function home(options: { stack?: boolean } = {}) {
  const doc = new FakeDocument()
  const element = (id: string): FakeElement => {
    const el = doc.createElement('div')
    el.id = id
    doc.body.append(el)
    return el
  }
  const drawer = element('history-drawer')
  const body = element('history-body')
  const close = element('history-close')
  ;(globalThis as { document?: Document }).document = asDocument(doc)
  const history = new FakeHistory()
  const stack: BackStack | null = options.stack === false ? null : createBackStack(history, history)
  const store = { allSessions: async () => [] } as unknown as Store
  const drawerHistory = new SessionHistory(store, () => {}, stack)
  drawerHistory.mount()
  return {
    doc, drawer, body, close, history, stack, drawerHistory,
    get shown() { return drawer.classList.contains('open') },
    /** Android's Back, as handleBackButton hands it to the stack, and the popstate it brings. */
    async back() {
      stack?.back()
      history.flush()
      await settle()
      history.flush()
    },
  }
}

test('Back with Past scans open closes it and nothing under it', async () => {
  const page = home()
  // A layer under the drawer, as a sheet on Home is: Back must reach the drawer first.
  let underClosed = false
  const under = page.stack!.push({ close: () => { underClosed = true } })
  await page.drawerHistory.open()
  assert.equal(page.shown, true)
  assert.equal(page.stack!.depth, 2, 'the drawer is the top layer')
  assert.equal(page.history.depth, 2)

  await page.back()
  assert.equal(page.shown, false, 'Back closes the drawer')
  assert.equal(underClosed, false, 'and leaves the layer under it open')
  assert.equal(under.open, true)
  assert.equal(page.stack!.depth, 1)
  assert.equal(page.history.depth, 1)

  await page.back()
  assert.equal(underClosed, true, 'the next Back reaches the layer under it')
})

test('closing Past scans under a layer opened over it leaves that layer open', async () => {
  const page = home()
  await page.drawerHistory.open()
  // The walk's Back guard or a sheet that opened by itself while the drawer was up.
  let overClosed = false
  const over = page.stack!.push({ close: () => { overClosed = true } })
  page.close.click()
  page.history.flush()
  assert.equal(page.shown, false, 'the drawer hides')
  assert.equal(overClosed, false, 'the layer over it stays open')
  assert.equal(over.open, true)
  assert.equal(page.history.depth, 2, 'and keeps its history entry')

  await page.back()
  assert.equal(overClosed, true, 'Back closes the layer over it first')
  await page.back()
  assert.equal(page.stack!.depth, 0)
  await page.drawerHistory.open()
  assert.equal(page.stack!.depth, 1, 'the drawer opens again on a layer of its own')
})

test('closing Past scans from its own controls takes its entry off the history, so no Back is spent on it', async () => {
  for (const how of ['close button', 'scrim', 'Escape'] as const) {
    const page = home()
    await page.drawerHistory.open()
    if (how === 'close button') page.close.click()
    else if (how === 'scrim') page.drawer.click()
    else page.doc.fire('keydown', { key: 'Escape' })
    assert.equal(page.shown, false, `${how} closes the drawer`)
    page.history.flush()
    assert.equal(page.stack!.depth, 0, `${how}: no layer is left open`)
    assert.equal(page.history.depth, 0, `${how}: its history entry is gone`)
  }
})

test('Past scans opened twice is one layer, and opens again after a Back', async () => {
  const page = home()
  await page.drawerHistory.open()
  await page.drawerHistory.open()
  assert.equal(page.stack!.depth, 1, 'a second open only draws the list again')
  assert.equal(page.history.depth, 1)

  await page.back()
  assert.equal(page.shown, false)
  assert.equal(page.stack!.depth, 0)

  // Closing it again from code after Back has closed it does nothing to the history.
  page.drawerHistory.close()
  page.history.flush()
  assert.equal(page.history.depth, 0)
  assert.equal(page.history.pendingTraversals, 0)

  await page.drawerHistory.open()
  assert.equal(page.shown, true, 'it opens again')
  assert.equal(page.stack!.depth, 1, 'on a layer of its own')
  await page.back()
  assert.equal(page.shown, false)
})

test('the toggle closes Past scans through its layer as well', async () => {
  const page = home()
  page.drawerHistory.toggle()
  await settle()
  assert.equal(page.stack!.depth, 1)
  page.drawerHistory.toggle()
  page.history.flush()
  assert.equal(page.shown, false)
  assert.equal(page.stack!.depth, 0)
  assert.equal(page.history.depth, 0)
})

test('a drawer given no stack opens and closes as before and touches no history', async () => {
  const page = home({ stack: false })
  await page.drawerHistory.open()
  assert.equal(page.shown, true)
  page.close.click()
  assert.equal(page.shown, false)
  assert.equal(page.history.depth, 0)
  assert.equal(page.history.entries.length, 1)
})
