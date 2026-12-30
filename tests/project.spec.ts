/**
 * Project management API tests — exercises the Hono server's
 * /projects and /process-scan endpoints via the Vite dev server proxy.
 *
 * Run:
 *   npx playwright test tests/project.spec.ts
 */
import { test, expect, type APIRequestContext } from '@playwright/test'
import { tinyGlb } from './support/tiny-place'

// 5173 here is just the last-resort default (matches VITE_PORT's own default in
// main.ts/vite.config.ts). Set VITE_URL to point at a differently-ported instance.
// VITE_URL names the dev server under test; unset, this machine's own (a phone needs the tailnet name, see playwright.config.ts).
const BASE = process.env['VITE_URL'] ?? 'https://localhost:5173'

// ── /projects ─────────────────────────────────────────────────────────────────

test.describe('GET /projects', () => {
  test('returns 200 with JSON array', async ({ request }) => {
    const resp = await request.get(`${BASE}/projects`)
    expect(resp.status()).toBe(200)
    const body = await resp.json() as unknown[]
    expect(Array.isArray(body)).toBeTruthy()
  })

  test('CORS header present', async ({ request }) => {
    const resp = await request.get(`${BASE}/projects`)
    expect(resp.headers()['access-control-allow-origin']).toBeTruthy()
  })
})

test.describe('POST /projects', () => {
  test('creates project with name, address, notes', async ({ request }) => {
    const resp = await request.post(`${BASE}/projects`, {
      data: { name: 'Test Building', address: '1 Test St', notes: 'Playwright test' },
    })
    expect(resp.status()).toBe(201)
    const body = await resp.json() as Record<string, unknown>
    expect(typeof body['projectId']).toBe('string')
    expect(body['name']).toBe('Test Building')
    expect(body['address']).toBe('1 Test St')
    expect(body['notes']).toBe('Playwright test')
    expect(typeof body['createdAt']).toBe('number')
    expect(Array.isArray(body['floors'])).toBeTruthy()
  })

  test('returns 400 when name is missing', async ({ request }) => {
    const resp = await request.post(`${BASE}/projects`, {
      data: { address: 'No name' },
    })
    expect(resp.status()).toBe(400)
  })

  test('new project appears in GET /projects list', async ({ request }) => {
    const createResp = await request.post(`${BASE}/projects`, {
      data: { name: `Scan Site ${Date.now()}` },
    })
    expect(createResp.status()).toBe(201)
    const created = await createResp.json() as { projectId: string; name: string }

    const listResp = await request.get(`${BASE}/projects`)
    const list = await listResp.json() as Array<{ projectId: string }>
    expect(list.some(p => p.projectId === created.projectId)).toBeTruthy()
  })

  test('new project has default Ground Floor', async ({ request }) => {
    const resp = await request.post(`${BASE}/projects`, {
      data: { name: 'Floor Test' },
    })
    const body = await resp.json() as { floors: Array<{ name: string; level: number }> }
    expect(body.floors.length).toBeGreaterThanOrEqual(1)
    expect(body.floors[0]?.name).toBeTruthy()
    expect(body.floors[0]?.level).toBe(0)
  })
})

test.describe('GET /projects/:id', () => {
  test('returns the created project', async ({ request }) => {
    const createResp = await request.post(`${BASE}/projects`, {
      data: { name: 'Get By ID' },
    })
    const created = await createResp.json() as { projectId: string }

    const getResp = await request.get(`${BASE}/projects/${created.projectId}`)
    expect(getResp.status()).toBe(200)
    const body = await getResp.json() as { projectId: string; name: string }
    expect(body.projectId).toBe(created.projectId)
    expect(body.name).toBe('Get By ID')
  })

  test('returns 404 for unknown ID', async ({ request }) => {
    const resp = await request.get(`${BASE}/projects/nonexistent-id-12345`)
    expect(resp.status()).toBe(404)
  })
})

test.describe('PUT /projects/:id', () => {
  test('updates project name and notes', async ({ request }) => {
    const createResp = await request.post(`${BASE}/projects`, {
      data: { name: 'Before Update' },
    })
    const created = await createResp.json() as { projectId: string; floors: unknown[]; createdAt: number }

    const updated = {
      ...created,
      name: 'After Update',
      notes: 'Updated in test',
    }
    const putResp = await request.put(`${BASE}/projects/${created.projectId}`, {
      data: updated,
    })
    expect(putResp.status()).toBe(200)
    const body = await putResp.json() as { name: string; notes: string; updatedAt: number }
    expect(body.name).toBe('After Update')
    expect(body.notes).toBe('Updated in test')
    expect(body.updatedAt).toBeGreaterThanOrEqual(created.createdAt)
  })

  test('returns 404 for unknown ID', async ({ request }) => {
    const resp = await request.put(`${BASE}/projects/no-such-id`, {
      data: { projectId: 'no-such-id', name: 'X', createdAt: 0, updatedAt: 0, floors: [] },
    })
    expect(resp.status()).toBe(404)
  })
})

test.describe('DELETE /projects/:id', () => {
  test('deletes and returns ok:true', async ({ request }) => {
    const createResp = await request.post(`${BASE}/projects`, {
      data: { name: 'To Delete' },
    })
    const created = await createResp.json() as { projectId: string }

    const delResp = await request.delete(`${BASE}/projects/${created.projectId}`)
    expect(delResp.status()).toBe(200)
    const body = await delResp.json() as { ok: boolean }
    expect(body.ok).toBe(true)

    // Confirm gone
    const getResp = await request.get(`${BASE}/projects/${created.projectId}`)
    expect(getResp.status()).toBe(404)
  })

  test('returns 404 for already-deleted project', async ({ request }) => {
    const createResp = await request.post(`${BASE}/projects`, {
      data: { name: 'Delete Twice' },
    })
    const created = await createResp.json() as { projectId: string }

    await request.delete(`${BASE}/projects/${created.projectId}`)
    const resp = await request.delete(`${BASE}/projects/${created.projectId}`)
    expect(resp.status()).toBe(404)
  })
})

// ── /process-scan ─────────────────────────────────────────────────────────────

/** A scan the server stores, uploaded as the scanner uploads one. Its filename. */
async function storedScan(request: APIRequestContext, label: string): Promise<string> {
  const resp = await request.post(`${BASE}/upload-scan`, {
    multipart: {
      file: { name: `${label}.glb`, mimeType: 'model/gltf-binary', buffer: tinyGlb() },
      metadata: JSON.stringify({ detectionCount: 1, labels: ['chair'], exportedAt: new Date().toISOString() }),
    },
  })
  expect(resp.status()).toBe(200)
  return (await resp.json() as { filename: string }).filename
}

test.describe('POST /process-scan', () => {
  // A request names its scan. There is no fallback to the newest scan on the server, which was anyone's (wave 14, F-30).
  test('returns 400 when no scan is named', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, { data: { action: 'object-count', filename: '' } })
    expect(resp.status()).toBe(400)
  })

  test('returns 400 when action is missing', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { filename: 'scan.glb' },
    })
    expect(resp.status()).toBe(400)
  })

  // The scan must be one the server stores: the name is kept in the job the action is recorded as.
  test('returns 404 for a scan the server does not store', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'object-count', filename: `not-stored-${Date.now()}.glb` },
    })
    expect(resp.status()).toBe(404)
  })

  test('object-count returns action + result string', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'object-count', filename: await storedScan(request, 'proc-count') },
    })
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { action: string; result: string }
    expect(body.action).toBe('object-count')
    expect(typeof body.result).toBe('string')
    expect(body.result.length).toBeGreaterThan(0)
  })

  test('scene-description returns action + result string', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'scene-description', filename: await storedScan(request, 'proc-desc') },
    })
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { action: string; result: string }
    expect(body.action).toBe('scene-description')
    expect(typeof body.result).toBe('string')
  })

  test('floor-plan returns action + result string', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'floor-plan', filename: await storedScan(request, 'proc-floor') },
    })
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { action: string; result: string }
    expect(body.action).toBe('floor-plan')
    expect(typeof body.result).toBe('string')
  })

  test('mesh-cleanup returns recommendations', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'mesh-cleanup', filename: await storedScan(request, 'proc-mesh') },
    })
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { action: string; result: string }
    expect(body.action).toBe('mesh-cleanup')
    expect(body.result.toLowerCase()).toContain('mesh')
  })

  test('room-segment returns suggestions', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'room-segment', filename: await storedScan(request, 'proc-rooms') },
    })
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { action: string; result: string }
    expect(body.action).toBe('room-segment')
    expect(body.result.length).toBeGreaterThan(0)
  })

  test('unknown action returns 400 naming the supported ones', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'not-a-real-action', filename: await storedScan(request, 'proc-unknown') },
    })
    expect(resp.status()).toBe(400)
    const body = await resp.json() as { error: string }
    expect(body.error.toLowerCase()).toContain('unknown')
    expect(body.error).toContain('object-count')
  })

  test('response includes processedAt timestamp', async ({ request }) => {
    const resp = await request.post(`${BASE}/process-scan`, {
      data: { action: 'object-count', filename: await storedScan(request, 'proc-time') },
    })
    const body = await resp.json() as { processedAt: string }
    expect(typeof body.processedAt).toBe('string')
    expect(new Date(body.processedAt).getTime()).toBeGreaterThan(0)
  })
})

// ── /upload-summary ────────────────────────────────────────────────────────────

test.describe('POST /upload-summary', () => {
  test('stores markdown summary with its session and returns filename', async ({ request }) => {
    const md = `# Session Summary\n\nGenerated by Playwright test at ${new Date().toISOString()}\n`
    // A summary is kept with the capture session it describes (wave 14, F-08).
    const opened = await request.post(`${BASE}/sessions`, { data: {} })
    expect(opened.status()).toBe(201)
    const { sessionId } = await opened.json() as { sessionId: string }
    const resp = await request.post(`${BASE}/upload-summary`, {
      multipart: {
        file: {
          name: 'test-summary.md',
          mimeType: 'text/markdown',
          buffer: Buffer.from(md),
        },
        sessionId,
      },
    })
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { filename: string }
    expect(typeof body.filename).toBe('string')
    expect(body.filename.endsWith('.md')).toBeTruthy()
  })

  test('returns 400 when no file is provided', async ({ request }) => {
    const resp = await request.post(`${BASE}/upload-summary`, {
      multipart: {},
    })
    expect(resp.status()).toBe(400)
  })
})
