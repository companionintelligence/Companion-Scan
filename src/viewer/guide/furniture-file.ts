import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { furniture, releaseFurniture } from './furniture.ts'
import { newDesign, validateDraft, type DesignItem } from './design.ts'

/** Export only the proposed furniture. Keep private IDs, notes, room data, guide,
 * photos and registration points out of the artifact. Use a local origin. */
export async function furnitureFile(items: DesignItem[]) {
  const draft = newDesign()
  draft.layouts[0].items = items
  validateDraft(draft)
  if (!items.length) throw Error('Add furniture first')
  const scene = new THREE.Scene()
  scene.name = 'What if - proposed furniture'
  scene.userData = { source: 'Illustrative design only', units: 'metres', measured: false }
  const x = items[0].x,
    z = items[0].z
  try {
    for (const [i, item] of items.entries()) {
      const model = furniture(item, i)
      model.position.x -= x
      model.position.z -= z
      model.userData = { kind: item.kind, proposed: true }
      scene.add(model)
    }
    const data = await new GLTFExporter().parseAsync(scene, { binary: true })
    if (!(data instanceof ArrayBuffer)) throw Error('Could not export model')
    return data
  } finally {
    releaseFurniture(scene)
  }
}
