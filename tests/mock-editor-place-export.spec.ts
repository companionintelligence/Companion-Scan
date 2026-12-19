import { test, expect, type Page } from '@playwright/test'
import { openSampleHome, sampleHome } from './support/sample-home'
import { roomGlb } from './support/room-glb'

test.use({ serviceWorkers: 'block' })

const bytes = roomGlb([])
const completed = {
  worldId: 'w', jobId: 'export-one', type: 'export-world', status: 'completed', updatedAt: '2026-12-19T08:00:00Z',
  artifacts: [{ type: 'world-glb', label: 'Home', url: 'https://untrusted.example.org/file',
    metadata: { scanCount: 4, missingScans: [], bytes: bytes.length, sha256: 'digest', sourceRevision: 'current' } }],
}

async function place(page: Page, viewer = false) {
  const token = viewer ? 'viewer-key' : 'editor-key'
  const role = viewer ? 'viewer' : 'editor'
  const home = await sampleHome(page, {
    world: { members: [{ memberId: role, role, token }] },
    share: { status: viewer ? 403 : 200, json: { role } },
  })
  const files: URL[] = []
  await page.route(url => url.pathname.endsWith('/project-home/jobs'), route => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 202, json: { ...completed, status: 'queued' } })
    return route.fulfill({ json: [completed] })
  })
  await page.route(url => url.pathname.endsWith('/export.glb'), route => {
    files.push(new URL(route.request().url()))
    return route.fulfill({ body: bytes, contentType: 'model/gltf-binary' })
  })
  await openSampleHome(page, '&token=' + token)
  await page.locator('#toolbar-project').click()
  return { home, files, token }
}

for (const viewer of [false, true]) {
  test(viewer ? 'a viewer downloads the saved file without starting work' : 'one click builds and downloads the whole Place without publishing or sending a scan ID', async ({ page }) => {
    if (viewer) await page.setViewportSize({ width: 390, height: 844 })
    const { home, files, token } = await place(page, viewer)
    const button = page.locator('#place-export')
    await expect(button).toHaveText(viewer ? 'Download Place (GLB)' : 'Export whole Place (GLB)')
    const download = page.waitForEvent('download')
    await button.click()
    if (!viewer) await expect(button).toBeDisabled()
    expect((await download).suggestedFilename()).toBe('project-home.world.glb')
    await expect(button).toBeEnabled()
    expect(home.writes).toEqual(viewer ? [] : [{ method: 'POST', path: '/worlds/project-home/jobs', body: { type: 'export-world' } }])
    expect(files).toHaveLength(1)
    expect(files[0]!.pathname).toBe('/worlds/project-home/export.glb')
    expect(files[0]!.searchParams.get('token')).toBe(token)
    expect(files[0]!.searchParams.get('jobId')).toBe('export-one')
  })
}

test('an editor sees a partial export explanation and can retry without downloading it', async ({ page }) => {
  const { files } = await place(page)
  await page.route(url => url.pathname.endsWith('/project-home/jobs'), route => route.fulfill({
    json: { ...completed, artifacts: [{ ...completed.artifacts[0], metadata: { ...completed.artifacts[0]!.metadata, scanCount: 3, missingScans: ['s-hall'] } }] },
  }))
  await page.locator('#place-export').click()
  await expect(page.locator('#place-export-note')).toContainText('Some scans are missing')
  await expect(page.locator('#place-export')).toBeEnabled()
  expect(files).toEqual([])
})
