import { test, expect, type Page } from '@playwright/test'
import { NodeIO } from '@gltf-transform/core'
import { readFile } from 'node:fs/promises'
import { homePlace, homeWorld, openSampleHome, sampleHome } from './support/sample-home'
import { roomGlb } from './support/room-glb'

test.use({ serviceWorkers: 'block' })

async function editor(page: Page, viewer = false) {
  const world = homeWorld()
  const scans = world.scans as Array<Record<string, unknown>>
  const frame = { method: 'two-point-ground', frameId: 'home-ref', separationM: 1 }
  for (const scan of scans) Object.assign(scan, {
    calibrationFrameId: frame.frameId, calibrationCheckedBy: 'constellation', calibrationFitPointsUsed: 3,
    calibrationFitRmsM: .01, scaleKind: 'metric', calibrationMethod: frame.method, placementSource: 'place-frame',
  })
  scans[1]!.scaleKind = 'estimated-metric'
  const role = viewer ? 'viewer' : 'editor'
  const home = await sampleHome(page, {
    world: { scans, members: [{ memberId: role, role, token: role + '-key' }] },
    share: { status: viewer ? 403 : 200, json: { role } },
  })
  await page.route(url => url.pathname === '/projects', route => route.fulfill({ json: [{ ...homePlace(), spatialFrame: frame }] }))
  const io = new NodeIO()
  const doc = await io.readBinary(roomGlb([
    { id: 'sample-a', label: 'private-tag', confidence: 1, size: [1, 1, 1], at: [0, 0, 0] },
    { id: 'sample-b', label: 'sample-room', confidence: 1, size: [4, 2.5, 3], at: [0, 1.25, 0] },
  ]))
  doc.getRoot().listNodes().find(n => n.getName() === 'sample-b')!.setExtras({ type: 'xr_mesh', roomUser: 'private-name' })
  const floor = doc.createAccessor().setType('VEC3').setBuffer(doc.getRoot().listBuffers()[0]!)
    .setArray(new Float32Array([-2,0,-1.5, 2,0,-1.5, 2,0,1.5, -2,0,1.5]))
  const order = doc.createAccessor().setType('SCALAR').setBuffer(doc.getRoot().listBuffers()[0]!)
    .setArray(new Uint16Array([0,2,1, 2,0,3]))
  doc.getRoot().listScenes()[0]!.addChild(doc.createNode('private-floor').setExtras({ type: 'xr_plane' })
    .setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', floor).setIndices(order))))
  const sample = await io.writeBinary(doc)
  await page.route(url => ['/scans/s-living.glb', '/scans/s-hall.glb'].includes(url.pathname), route => route.fulfill({
    contentType: 'model/gltf-binary', body: Buffer.from(sample),
  }))
  await openSampleHome(page, '&token=' + role + '-key')
  await page.locator('#toolbar-project').click()
  return home
}

test('save only selected measured surfaces for CADground with no writes or shared metadata', async ({ page }, info) => {
  const home = await editor(page)
  await page.locator('#cadground-export').click()
  const review = page.getByRole('dialog', { name: 'Review for CADground' })
  const save = review.getByRole('button', { name: 'Save GLB' })
  await expect(save).toBeDisabled()
  await expect(review.getByLabel(/Kitchen scan/)).toBeDisabled()
  await review.getByLabel(/Living room scan/).check()
  await expect(review.getByRole('status')).toContainText('4 × 3 × 2.5 m')
  await review.getByLabel(/Hall scan/).check()
  await expect(save).toBeDisabled()
  await expect(review.getByRole('status')).toContainText('Choose this scan alone')
  await review.getByLabel(/Hall scan/).uncheck()
  const draft = page.waitForEvent('download')
  await review.getByRole('button', { name: 'Plane OBJ' }).click()
  const obj = await draft
  expect(obj.suggestedFilename()).toBe('room-planes.obj')
  const model = info.outputPath('draft.obj')
  await obj.saveAs(model)
  const text = await readFile(model, 'utf8')
  expect(text.match(/^f /gm)).toHaveLength(2)
  expect(text).not.toMatch(/private-|s-living|editor-key|sample-b/)
  await page.screenshot({ path: info.outputPath('review.png') })
  await page.setViewportSize({ width: 390, height: 800 })
  expect(await review.evaluate(d => d.scrollWidth <= d.clientWidth)).toBeTruthy()
  await page.screenshot({ path: info.outputPath('phone.png') })
  const downloading = page.waitForEvent('download')
  await save.click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('room-surfaces.glb')
  const file = info.outputPath('handoff.glb')
  await download.saveAs(file)
  const bytes = await readFile(file)
  expect(bytes.toString()).not.toMatch(/private-|s-living|editor-key|sample-b/)
  const doc = await new NodeIO().readBinary(bytes)
  expect(doc.getRoot().listAccessors()[0]!.getCount()).toBe(42)
  expect(home.writes).toEqual([])
  await expect(review).toHaveCount(0)
})

test('a shared viewer cannot invoke CADground review', async ({ page }) => {
  await editor(page, true)
  await expect(page.locator('#cadground-export')).toBeHidden()
})
