/**
 * The Scan server form's logic (src/ui/server-setting.ts): what a test of an address
 * finds, and the words for every answer and every refusal. The form itself is DOM and
 * is exercised in the shells; fetch is a stand-in here, so this runs in Node.
 *
 * Run: npm run test:server-setting
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkInference, CHECK_TEXT, PROBLEM_TEXT, checkMessage, checkServer, probeScanServer, formAddress, openServerDialog } from '../../../src/ui/server-setting.ts'
import type { ServerAddressProblem } from '../../../src/shared/api-base.ts'

const ORIGIN = 'https://scan.example.ts.net'

/** A fetch that answers with `respond`, and records what it was asked and how. */
function fakeFetch(respond: () => Response | Promise<Response>) {
  const asked: Array<{ url: string, init: RequestInit | undefined }> = []
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(input), init })
    return await respond()
  }) as typeof fetch
  return { fetchFn, asked }
}

test('recognition requires a detector response and distinguishes overload and sign-in', async () => {
  const sample = new Blob(['fixture'])
  for (const status of [401,403,503,504]) {
    const {fetchFn,asked}=fakeFetch(()=>new Response('',{status}))
    const result=await checkInference(ORIGIN,sample,fetchFn)
    assert.equal(result.ok,false)
    assert.equal(asked[0]?.url,ORIGIN+'/infer')
    assert.equal(asked[0]?.init?.redirect,'error')
    assert.equal(asked.length,1)
  }
  for (const body of [{status:'ok'},[{}],[null],[]]) {
    const {fetchFn}=fakeFetch(()=>Response.json(body))
    assert.equal((await checkInference(ORIGIN,sample,fetchFn)).ok,Array.isArray(body)&&body.length===0)
  }
})

test('a Scan server is what answers /health with status ok and a model', async () => {
  const { fetchFn, asked } = fakeFetch(() => Response.json({ status: 'ok', model: 'Ollama/qwen3-vl:4b', engineLoadState: 'ready' }))
  assert.equal(await checkServer(ORIGIN, fetchFn), 'ok')
  assert.equal(asked[0]?.url, `${ORIGIN}/health`)
  assert.equal(asked[0]?.init?.credentials, 'omit', 'a test sends no cookie and no token to an address not yet saved')
})

test('a single credential-free check distinguishes the sync receipt version from reachability', async () => {
  for (const version of [1, 2, '1', null]) {
    const { fetchFn, asked } = fakeFetch(() => Response.json({
      status: 'ok', model: 'ready', captureProtocol: { syncPointReceipt: version },
    }))
    assert.deepEqual(await probeScanServer(ORIGIN, fetchFn), { check: 'ok', confirmsSync: version === 1 })
    assert.equal(asked.length, 1)
    assert.equal(asked[0]?.init?.credentials, 'omit')
    assert.equal(asked[0]?.init?.redirect, 'error')
  }
  const legacy = fakeFetch(() => Response.json({ status: 'ok', model: 'ready' }))
  assert.deepEqual(await probeScanServer(ORIGIN, legacy.fetchFn), { check: 'ok', confirmsSync: false })
})

test('anything else that answers is not a Scan server', async () => {
  const answers = [
    () => new Response('<!doctype html>', { status: 404 }),
    () => new Response('<!doctype html><title>Hub</title>', { status: 200, headers: { 'content-type': 'text/html' } }),
    () => Response.json({ status: 'ok' }),
    () => Response.json({ status: 'starting', model: 'x' }),
    () => Response.json({ error: 'nope' }, { status: 500 }),
  ]
  for (const answer of answers) {
    assert.equal(await checkServer(ORIGIN, fakeFetch(answer).fetchFn), 'not-scan')
  }
})

test('no answer at all, a timeout, and a refused origin are one answer', async () => {
  const thrown = fakeFetch(() => { throw new TypeError('Failed to fetch') })
  assert.equal(await checkServer(ORIGIN, thrown.fetchFn), 'no-answer')
  const aborted = fakeFetch(() => { throw new DOMException('timed out', 'TimeoutError') })
  assert.equal(await checkServer(ORIGIN, aborted.fetchFn), 'no-answer')
})

test('every refusal and every answer has words, and none of them shows a secret', () => {
  const problems: ServerAddressProblem[] = ['empty', 'not-a-url', 'not-https', 'has-path', 'has-credentials', 'own-origin']
  assert.deepEqual(Object.keys(PROBLEM_TEXT).sort(), [...problems].sort())
  for (const text of [...Object.values(PROBLEM_TEXT), ...Object.values(CHECK_TEXT)]) {
    assert.ok(text.length > 0)
    assert.doesNotMatch(text, /token|key|password:/i)
  }
  assert.match(PROBLEM_TEXT['not-https'], /https:\/\//)
})

test('a save says it saved, and then what the test found', () => {
  assert.equal(checkMessage('ok', false), 'A Scan server answered.')
  assert.equal(checkMessage('ok', true), 'Saved. A Scan server answered.')
  assert.equal(checkMessage('no-answer', true), `Saved. ${CHECK_TEXT['no-answer']}`)
})

test('the Add server dialog says a Scan server is optional', () => {
  class El {
    tag: string
    children: El[] = []
    textContent = ''
    value = ''
    dataset: Record<string, string> = {}
    constructor(tag: string) { this.tag = tag }
    get ownerDocument(): unknown { return doc }
    append(...nodes: El[]): void { this.children.push(...nodes) }
    setAttribute(): void {}
    addEventListener(): void {}
    focus(): void {}
    showModal(): void {}
    all(): El[] { return [this, ...this.children.flatMap((child) => child.all())] }
  }
  const doc = { createElement: (tag: string) => new El(tag), body: new El('body') }
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true })
  try {
    const dialog = openServerDialog() as unknown as El
    const intro = dialog.all().find((el) => el.tag === 'p')
    assert.equal(intro?.textContent, 'A Scan server is optional. If you have your own, such as the one on your Companion Hub, enter its https address.')
  } finally {
    if (saved) Object.defineProperty(globalThis, 'document', saved)
    else delete (globalThis as unknown as Record<string, unknown>)['document']
  }
})

test('the form takes the address the device already uses as it is, and anything typed must be https', () => {
  // The desktop app's own computer's server, which only a Portal sign-in sets (src/shared/api-base.ts, savedServerAddress).
  const local = 'http://localhost:8000'
  assert.deepEqual(formAddress(local, local), { ok: true, origin: local })
  assert.deepEqual(formAddress(` ${local} `, local), { ok: true, origin: local })
  assert.deepEqual(formAddress('http://localhost:8001', local), { ok: false, problem: 'not-https' }, 'another one typed is refused')
  assert.deepEqual(formAddress(local, ''), { ok: false, problem: 'not-https' }, 'with no server in use, nothing is taken as it is')
  assert.deepEqual(formAddress('scan.example.ts.net', local), { ok: true, origin: ORIGIN })
  assert.deepEqual(formAddress('', ''), { ok: false, problem: 'empty' })
})
