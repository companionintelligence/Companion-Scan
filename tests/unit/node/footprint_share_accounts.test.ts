/**
 * Share's Send to Companion Memory in a place with scans of two accounts (src/ui/fp/share.ts): the server takes only the
 * caller's own, as the question says, so the others are no failure.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { MEMORY_KEEP_COPY } from '../../../src/ui/fp/memory-keep.ts'
import { SHARE_COPY } from '../../../src/ui/fp/share-copy.ts'
import type { ShareHost } from '../../../src/ui/fp/share.ts'
import { asDocument } from '../../support/fake-dom.ts'
import { open, press, settle } from '../../support/hub-login.ts'

// Share's codes sit on the vendored QR encoder, which Node cannot strip. No test here reads a code.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../qr-code.ts' && context.parentURL?.endsWith('/src/ui/fp/code-plate.ts')) {
      return { url: 'data:text/javascript,' + encodeURIComponent('export function qrCodeSvg() { return "" }'), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
const { openShare } = await import('../../../src/ui/fp/share.ts')

/** Sends a place with these scans by hand and returns what the toast says. `mine` are the caller's own. */
async function send(scans: string[], mine: string[]): Promise<string> {
  const doc = open({ login: false, signIn: false, app: 'android' })
  const job = (scanId: string) => ({ jobId: `job-${scanId}`, type: 'memory-push', scanId, status: 'completed', artifacts: [{ type: 'memory-event', label: '', metadata: { glbFileId: 'file' } }] })
  const host: ShareHost = {
    projectId: 'home', placeName: 'Home', serverName: 'beta-red', serverUrl: 'https://beta-red.example', scanId: null, canEdit: true, token: '', signIn: () => undefined,
    request: async (method, path, body) => {
      if (path === '/memory/status') return Response.json({ enabled: true, hub: false, baseUrl: 'https://memory.example.com' })
      if (path.includes('/share')) return Response.json({ role: 'editor', links: {} })
      if (path.includes('/memory-keep')) return Response.json({ error: 'x' }, { status: 403 })
      if (path.includes('/jobs') && method === 'GET') return Response.json(mine.map(job))
      if (path.includes('/jobs')) {
        const { scanId } = body as { scanId: string }
        return mine.includes(scanId) ? Response.json(job(scanId), { status: 202 }) : Response.json({ error: 'x', code: 'other-account' }, { status: 403 })
      }
      return Response.json({ worldId: 'w', shareSlug: 'project-home', members: [], jobs: [], scans: scans.map((scanId) => ({ scanId, filename: `${scanId}.glb` })) })
    },
  }
  openShare(asDocument(doc), host)
  await settle()
  const row = doc.getElementById('share-memory')!
  ;(row.querySelector('button') ?? row).click()
  await settle()
  const question = doc.getElementById('memory-ask-sheet')!
  assert.ok(question.textContent.includes(MEMORY_KEEP_COPY.others), question.textContent)
  press(question, MEMORY_KEEP_COPY.send)
  for (let i = 0; i < 40; i++) {
    const toast = doc.body.querySelector('.fp-toast')
    if (toast) return toast.textContent
    await new Promise((resolve) => setTimeout(resolve, 100))
    await settle()
  }
  assert.fail('no toast')
}

test('another account\'s scans stay, and that is no failure of sending one\'s own', async () => {
  assert.match(await send(['mine', 'theirs'], ['mine']), new RegExp(SHARE_COPY.memorySent))
  assert.match(await send(['theirs'], []), new RegExp(MEMORY_KEEP_COPY.others))
})
