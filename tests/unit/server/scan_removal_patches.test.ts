/**
 * What deleting a scan does to the patch log (server/world/scan_removal_patches.ts, used by removeScanFromWorlds in
 * server/main.ts). The scan's own patches go. A Thing's patch made while that scan was selected used to go too, though
 * it applies to the Thing in every scan that sees it (scan-tags recon §7c): now it stays while another scan sees the
 * Thing, without the deleted scan's id in it, and goes once the last scan that saw the Thing is deleted. The route
 * itself is in scan_patch_deletion_route.test.ts.
 *
 *   node --test scan_removal_patches.test.ts
 */
import { assertEquals } from './assert.ts'
import { patchesAfterScanRemoval } from '../../../server/world/scan_removal_patches.ts'
import type { EditPatch } from '../../../src/world/types.ts'
import { test } from 'node:test'

const AT = '2026-11-28T10:00:00.000Z'
const patch = (patchId: string, over: Partial<EditPatch>): EditPatch => ({
  patchId, worldId: 'world-default', targetId: 'x', scope: 'object', createdAt: AT, ...over,
})

const removed = { filename: '1700000000000_kitchen.glb', isRemovedScanId: (id: string | undefined) => id === 'scan-kitchen' || id === 'scan-legacy-kitchen' }

const OBSERVATIONS = [
  { thingId: 'thing-sofa', scanId: 'scan-kitchen' },
  { thingId: 'thing-sofa', scanId: 'scan-hall' },
  { thingId: 'thing-mug', scanId: 'scan-kitchen' },
]

test('the scan\'s own patches go: its placement, its notes, and every object patch made on it', () => {
  const patches = [
    patch('move', { scope: 'scan', scanId: 'scan-kitchen', targetId: removed.filename, transform: { matrix: [1] } }),
    patch('note', { scope: 'scan', targetId: removed.filename, notes: 'dark' }),
    patch('relabel', { scope: 'object', scanId: 'scan-kitchen', targetId: 'scan-kitchen:chair_001:lod', label: 'stool' }),
    patch('legacy', { scope: 'object', scanId: 'scan-legacy-kitchen', targetId: 'scan-legacy-kitchen:lamp_001:lod', label: 'lamp' }),
    patch('other', { scope: 'object', scanId: 'scan-hall', targetId: 'scan-hall:chair_001:lod', label: 'bench' }),
  ]
  const after = patchesAfterScanRemoval(patches, OBSERVATIONS, removed)
  assertEquals(after.patches.map((p) => p.patchId), ['other'])
  assertEquals(after.changed, true)
})

test('a Thing\'s patch made in the deleted scan stays while another scan sees the Thing, without that scan in it', () => {
  const relabel = patch('sofa-label', {
    scope: 'thing', scanId: 'scan-kitchen', targetId: 'thing-sofa', originTargetId: 'scan-kitchen:sofa_001:lod', label: 'Gran\'s sofa',
  })
  const after = patchesAfterScanRemoval([relabel], OBSERVATIONS, removed)
  assertEquals(after.patches, [{ patchId: 'sofa-label', worldId: 'world-default', targetId: 'thing-sofa', scope: 'thing', createdAt: AT, label: 'Gran\'s sofa' }])
  assertEquals(after.changed, true, 'rewritten, so the world file is written back')
  assertEquals(JSON.stringify(after.patches).includes('scan-kitchen'), false, 'no record names the deleted scan')
})

test('a Thing\'s patch about a Thing only the deleted scan saw goes with it, as before', () => {
  const after = patchesAfterScanRemoval([patch('mug-label', { scope: 'thing', scanId: 'scan-kitchen', targetId: 'thing-mug', label: 'cup' })], OBSERVATIONS, removed)
  assertEquals(after.patches, [])
})

test('patches of other scans, of Things made elsewhere and of the whole world are left exactly as they were', () => {
  const kept = [
    patch('hall-thing', { scope: 'thing', scanId: 'scan-hall', targetId: 'thing-sofa', label: 'couch' }),
    patch('no-scan-thing', { scope: 'thing', targetId: 'thing-sofa', label: 'settee' }),
    patch('placed-thing', { scope: 'thing', targetId: 'thing-placed', label: 'umbrella stand' }),
    patch('world-note', { scope: 'world', targetId: 'world', notes: 'the whole house' }),
  ]
  const after = patchesAfterScanRemoval(kept, OBSERVATIONS, removed)
  assertEquals(after.patches, kept, 'the hall still sees the sofa, and no scan ever saw the Thing a person placed')
  assertEquals(after.changed, false, 'nothing changed: the world need not be written')
})

test('a Thing\'s patch that names no scan goes when the deleted scan was the last to see the Thing', () => {
  // review C2: one an earlier deletion had kept, without its scan's id, never matched a deletion again.
  const after = patchesAfterScanRemoval([patch('mug-label', { scope: 'thing', targetId: 'thing-mug', label: 'cup' })], OBSERVATIONS, removed)
  assertEquals(after.patches, [])
  assertEquals(after.changed, true)
})

test('deleting both scans that see a Thing, B then A or A then B, takes the patch made in A with the last of them', () => {
  // review C2. Thing T is seen in scans A and B, and P was made on it while A was selected. A deleted scan's observations
  // stay in the world, so removeScanFromWorlds passes only those of the scan being deleted and of the scans still there.
  const sightings = [{ thingId: 'thing-t', scanId: 'scan-a' }, { thingId: 'thing-t', scanId: 'scan-b' }]
  const held = (...scanIds: string[]) => sightings.filter((o) => scanIds.includes(o.scanId))
  const scan = (scanId: string) => ({ filename: `${scanId}.glb`, isRemovedScanId: (id: string | undefined) => id === scanId })
  const p = patch('t-note', { scope: 'thing', scanId: 'scan-a', targetId: 'thing-t', originTargetId: 'scan-a:box_001:lod', notes: 'spare keys inside' })

  const afterB = patchesAfterScanRemoval([p], held('scan-a', 'scan-b'), scan('scan-b'))
  assertEquals([afterB.patches, afterB.changed], [[p], false], 'B first: A still sees T, and P is A\'s')
  assertEquals(patchesAfterScanRemoval(afterB.patches, held('scan-a'), scan('scan-a')).patches, [], 'then A: no scan left sees T')

  const afterA = patchesAfterScanRemoval([p], held('scan-a', 'scan-b'), scan('scan-a'))
  assertEquals(afterA.patches.map((x) => [x.patchId, x.scanId, x.originTargetId, x.notes]), [['t-note', undefined, undefined, 'spare keys inside']], 'A first: B still sees T')
  const afterAB = patchesAfterScanRemoval(afterA.patches, held('scan-b'), scan('scan-b'))
  assertEquals([afterAB.patches, afterAB.changed], [[], true], 'then B, the last scan that saw T: P goes with it')
})
