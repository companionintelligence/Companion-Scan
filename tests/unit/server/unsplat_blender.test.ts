/** Optional round trip against the actual exporters. Run npm run setup:unsplat, then
 * UNSPLAT_BLENDER=/path/to/blender node --test tests/unit/server/unsplat_blender.test.ts
 */
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { unzipSync } from 'fflate'
import { assert, assertEquals } from './assert.ts'
import { arkitGaussians, splatKitPly } from './layers_fixture.ts'
import { startServer } from './server_core_harness.ts'

const blender = process.env.UNSPLAT_BLENDER

test('Unsplat Blender round trip keeps centres, visuals and USDZ colliders together after a reload', {
  skip: !blender && 'Set UNSPLAT_BLENDER to run with Blender and the installed Unsplat tools',
}, async () => {
  const server = await startServer({}, async ({ scansDir }) => {
    const base = join(scansDir, 'room')
    const center = { x: 1, y: 2, z: 3 }
    const obb = { basis: 'scene-volume', center, size: { x: 2, y: 1, z: 0.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    const samples = arkitGaussians()
    samples[0]!.position = [1, 2, 3]
    await fs.writeFile(base + '.json', JSON.stringify({ detections: [{ label: 'Table', worldPos: center, obb }] }))
    await fs.writeFile(base + '.splat.ply', splatKitPly(samples))
    await fs.writeFile(base + '.splat-train.manifest.json', JSON.stringify({ status: 'ok', tool: 'splatkit' }))
  })
  try {
    const response = await server.get('/scans/room.glb/unsplat.zip')
    assertEquals(response.status, 200)
    const zip = unzipSync(response.body)
    assert(zip['unsplat/LICENSE'], 'Run npm run setup:unsplat before this test.')
    const cwd = join(server.root, 'export')
    for (const [name, data] of Object.entries(zip)) {
      const path = join(cwd, name)
      await fs.mkdir(dirname(path), { recursive: true })
      await fs.writeFile(path, data)
    }
    const run = async (blend: string, ...args: string[]) => {
      const { stdout } = await promisify(execFile)(blender!, ['-b', '--factory-startup', ...(blend ? [blend] : []),
        '--python-exit-code', '1', ...args], { cwd, timeout: 120_000 })
      return stdout
    }
    const dir = 'unsplat/scenes/scan'
    const blend = dir + '/scan_v1.blend'
    await run('', '--python', 'prepare.py')
    const edit = JSON.parse(await fs.readFile(join(cwd, dir, 'edit/shapes.json'), 'utf8'))
    assertEquals(edit.shapes[0].size, [2, 1, 0.5])
    assertEquals(edit.shapes[0].material, 'plastic')
    await run(blend, '--python', 'unsplat/tools/export_usd_scene.py', '--', dir + '/usd/scan.usd', dir + '/usd/textures')
    await run('', '--python', 'unsplat/tools/usd_set_physics.py', '--', dir + '/usd/scan.usd', dir + '/edit/shapes.json', '-', 'draft.usdz')
    // A viewport-disabled collection can leave matrix_world at the identity after Blender reopens the file.
    const log = await run(blend, '--python-expr', `
from pxr import Usd, UsdGeom, UsdPhysics, UsdShade
from mathutils import Vector
import bpy
ref = bpy.data.objects["Capture reference"]
point = ref.matrix_world @ ref.data.vertices[0].co
assert (point - Vector([1,-3,2])).length < 1e-5
stage = Usd.Stage.Open("draft.usdz")
assert UsdGeom.GetStageUpAxis(stage) == 'Z' and UsdGeom.GetStageMetersPerUnit(stage) == 1
collider = stage.GetPrimAtPath("/World/Physics/PHY_draft_0001_Table")
visual = stage.GetPrimAtPath("/World/Objects/draft_0001_Table")
assert len(stage.GetPrimAtPath("/World/Objects").GetChildren()) == 1
assert collider.HasAPI(UsdPhysics.CollisionAPI) and collider.GetAttribute("unsplat:fixed").Get()
mat, _ = UsdShade.MaterialBindingAPI(collider).ComputeBoundMaterial("physics")
assert mat.GetPrim().HasAPI(UsdPhysics.MaterialAPI)
for obj in (collider, visual):
    transform = UsdGeom.Xformable(obj).GetLocalTransformation()
    assert (Vector(transform.ExtractTranslation()) - point).length < 1e-5, str(obj.GetPath())
print("USDZ checked")
`)
    assert(log.includes('USDZ checked'))
  } finally {
    await server.stop()
  }
})
