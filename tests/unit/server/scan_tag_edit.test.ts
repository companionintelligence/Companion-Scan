/**
 * What POST /scans/:filename/tag-edits stores for a tag the phone edited after its scan went up (TAM-5,
 * server/world/scan_tag_edit.ts), on its own: the patch, and every refusal. The route itself is in
 * tag_crud_routes.test.ts.
 *
 *   node --test tests/unit/server/scan_tag_edit.test.ts
 */
import { assertEquals } from './assert.ts'
import { planScanTagEdit } from '../../../server/world/scan_tag_edit.ts'
import type { EditPatch } from '../../../src/world/types.ts'
import { test } from 'node:test'

const SOFA = '8f14e45f-ceea-467f-a0e6-8f1f2b3c4d5e'
const WORLD = { worldId: 'world-a', scans: [{ scanId: 'scan-a', filename: 'kitchen.glb' }] }
const plan = (body: Record<string, unknown>, world: Parameters<typeof planScanTagEdit>[1]['world'] = WORLD) =>
  planScanTagEdit(body, { world, filename: 'kitchen.glb', objectIds: new Set([SOFA, 'lamp_002']) })

test('an edit is the editor\'s object patch for the tag, named by the scan and the tag\'s objectId', () => {
  assertEquals(plan({ objectId: SOFA, label: ' Couch ', notes: 'by the window', facts: { brand: 'Acme', massG: null } }), {
    ok: true,
    patch: {
      worldId: 'world-a',
      scanId: 'scan-a',
      targetId: `scan-a:${SOFA}:lod`,
      scope: 'object',
      label: 'Couch',
      notes: 'by the window',
      facts: { brand: 'Acme', massG: null },
    },
  })
  // A tag of a scan exported before objectIds were stable is named by its node name, as its sidecar lists it.
  assertEquals(plan({ objectId: 'lamp_002', visible: false }), {
    ok: true,
    patch: { worldId: 'world-a', scanId: 'scan-a', targetId: 'scan-a:lamp_002:lod', scope: 'object', visible: false },
  })
  // null puts the scan's own label back, as it does in the editor.
  const cleared = plan({ objectId: SOFA, label: null })
  assertEquals(cleared.ok && cleared.patch.label, null)
  const fields = plan({ objectId: SOFA, fields: { serial: { type: 'string', value: 'SN-1' } } })
  assertEquals(fields.ok && fields.patch.fields, { serial: { type: 'string', value: 'SN-1' } })
})

test('a tag the scan does not hold, or a scan in no world yet, is a 404 whose code says whether it may change', () => {
  // Never: the phone stops sending the tag to this scan.
  assertEquals(plan({ objectId: 'chair_009', label: 'Chair' }), { ok: false, status: 404, code: 'tag-not-in-scan', error: 'That tag is not in this scan.' })
  // Not yet: the scan joins its Place later, and the phone keeps it.
  assertEquals(plan({ objectId: SOFA, label: 'Couch' }, { worldId: 'world-a', scans: [] }), {
    ok: false,
    status: 404,
    code: 'scan-not-in-place',
    error: 'This scan is not in a Place yet.',
  })
})

test('a cleared fact the tag went up with stays in the scan, and the answer says so (TAM-5)', () => {
  const captured = new Map([[SOFA, { brand: 'Ikea', model: 'Klippan', massG: 30000 }]])
  const planWith = (body: Record<string, unknown>, editPatches: EditPatch[] = []) =>
    planScanTagEdit(body, { world: { ...WORLD, editPatches, things: [], thingObservations: [] }, filename: 'kitchen.glb', objectIds: new Set([SOFA]), capturedFacts: captured })
  // Only facts the scan went up with, and no value a person set over them: nothing would change. Refused, not "saved".
  assertEquals(planWith({ objectId: SOFA, facts: { brand: null, model: null } }), {
    ok: false,
    status: 409,
    code: 'fact-in-scan',
    kept: ['brand', 'model'],
    error: 'The uploaded scan keeps the brand and model it went up with: a fact cannot be taken out of a scan once it is uploaded.',
  })
  // With a rename, and a fact the scan never had: those are stored, and the answer names the fact kept.
  assertEquals(planWith({ objectId: SOFA, label: 'Couch', facts: { brand: null, colors: null } }), {
    ok: true,
    patch: { worldId: 'world-a', scanId: 'scan-a', targetId: `scan-a:${SOFA}:lod`, scope: 'object', label: 'Couch', facts: { colors: null } },
    kept: ['brand'],
  })
  // A value a person set over the scan's is taken back, so the scan's own shows: stored, and still named as kept.
  const habitat: EditPatch = {
    patchId: 'patch-1', worldId: 'world-a', scanId: 'scan-a', targetId: `scan-a:${SOFA}:lod`, scope: 'object',
    createdAt: '2026-12-05T10:00:00.000Z', facts: { brand: 'Habitat' },
  }
  assertEquals(planWith({ objectId: SOFA, facts: { brand: null } }, [habitat]), {
    ok: true,
    patch: { worldId: 'world-a', scanId: 'scan-a', targetId: `scan-a:${SOFA}:lod`, scope: 'object', facts: { brand: null } },
    kept: ['brand'],
  })
  // A fact set to a value is a change like any other.
  const branded = planWith({ objectId: SOFA, facts: { brand: 'Habitat' } })
  assertEquals(branded.ok && branded.patch.facts, { brand: 'Habitat' })
  assertEquals(branded.ok && 'kept' in branded, false)
})

test('anything but a tag\'s texts, facts, fields and visibility is refused, and so is an edit that changes nothing', () => {
  const problem = (body: Record<string, unknown>) => {
    const result = plan(body)
    return result.ok ? null : result.status
  }
  assertEquals(problem({ objectId: SOFA, transform: { position: { x: 0, y: 0, z: 0 } } }), 400)
  assertEquals(problem({ objectId: SOFA, scope: 'thing', label: 'Couch' }), 400)
  assertEquals(problem({ objectId: SOFA, targetId: 'scan-b:x:lod', label: 'Couch' }), 400)
  assertEquals(problem({ objectId: '../sofa', label: 'Couch' }), 400)
  assertEquals(problem({ objectId: SOFA, label: 7 }), 400)
  assertEquals(problem({ objectId: SOFA, label: 'x'.repeat(81) }), 400)
  assertEquals(problem({ objectId: SOFA, visible: 'false' }), 400)
  assertEquals(problem({ objectId: SOFA, description: 'd'.repeat(501) }), 400)
  assertEquals(problem({ objectId: SOFA, facts: { massG: -1 } }), 400)
  assertEquals(problem({ objectId: SOFA }), 400)
  // '' keeps the current value: it changes nothing.
  assertEquals(plan({ objectId: SOFA, notes: '', category: '' }), { ok: false, status: 400, error: 'The edit changes nothing.' })
})
