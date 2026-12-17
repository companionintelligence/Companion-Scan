/**
 * Two of the picked thing's forms in the right panel: which physical thing it is linked to, under Advanced, and all nine
 * numbers of its position, rotation and scale, under Move's More numbers.
 *
 * The viewer owns the scene and the server calls. This module owns the fields' DOM and its events, and reaches the viewer
 * only through the ObjectPanelDeps it is mounted with. A typed number moves the thing as a drag does. Done saves it.
 *
 * A whole scan's placement is not here. Its numbers are Line up's (./stitch-tools.ts), where its size is locked, so a scan
 * root gets no XYZ fields.
 *
 * The XYZ conversions are pure and live in ./object-transform.ts.
 */
import type * as THREE from 'three'
import type { Thing } from '../world/types'
import {
  isValidTransformFields,
  parseFieldValue,
  readTransformFields,
  writeTransformFields,
  type TransformAxis,
  type TransformGroup,
} from './object-transform'

export interface ObjectPanelDeps {
  /** The picked object, or null. */
  selected: () => THREE.Object3D | null
  /** The id the server keys patches by (stableObjectId in the viewer). */
  targetIdOf: (obj: THREE.Object3D) => string
  /** The physical thing an object's observation was matched to, if any. */
  thingFor: (targetId: string) => Thing | null
  /** Tells everything that follows the gizmo (the readout, the unsaved-move markers) that the object moved. */
  moved: () => void
}

export interface ObjectPanel {
  /** Shows the object's link. Called when it is picked. */
  sync: (obj: THREE.Object3D) => void
  /** Shows the selected object's position, rotation and scale in the XYZ fields. */
  syncTransform: () => void
}

const TRANSFORM_INPUTS = '[data-xf-group]'

function setText(id: string, text: string): void {
  const el = document.getElementById(id)
  if (el) el.textContent = text
}

/** The line under the numbers, for what was typed. */
function setStatus(text: string): void {
  setText('edit-object-status', text)
}

const isScanRoot = (obj: THREE.Object3D): boolean => obj.userData['scope'] === 'scan-root'

export function mountObjectPanel(deps: ObjectPanelDeps): ObjectPanel {
  function thingLinkText(obj: THREE.Object3D): string {
    const thing = deps.thingFor(deps.targetIdOf(obj))
    if (!thing) return 'Not linked to a physical thing'
    return thing.origin === 'user'
      ? `${thing.canonicalLabel} (linked by you)`
      : `${thing.canonicalLabel} (matched across scans)`
  }

  function sync(obj: THREE.Object3D): void {
    setText('edit-thing-link', thingLinkText(obj))
    setStatus('')
  }

  function syncTransform(): void {
    const target = deps.selected()
    const fields = target && !isScanRoot(target) ? readTransformFields(target) : null
    for (const input of document.querySelectorAll<HTMLInputElement>(TRANSFORM_INPUTS)) {
      input.classList.remove('is-invalid')
      input.disabled = fields === null
      if (fields === null) {
        input.value = ''
        continue
      }
      // Leave a field alone while it is being typed in. The gizmo can still move the object.
      if (document.activeElement === input) continue
      const group = input.dataset['xfGroup'] as TransformGroup
      const axis = input.dataset['xfAxis'] as TransformAxis
      input.value = String(Number(fields[group][axis].toFixed(4)))
    }
  }

  function commitAxis(input: HTMLInputElement): void {
    const target = deps.selected()
    if (!target || isScanRoot(target)) return
    const group = input.dataset['xfGroup'] as TransformGroup
    const axis = input.dataset['xfAxis'] as TransformAxis
    const value = parseFieldValue(input.value)
    if (value === null) {
      input.classList.add('is-invalid')
      setStatus('Enter a number.')
      return
    }
    // Edit one axis of the object's current values, so the other fields are not rounded by the edit.
    const fields = readTransformFields(target)
    fields[group][axis] = value
    if (!isValidTransformFields(fields)) {
      input.classList.add('is-invalid')
      setStatus('A scale cannot be zero.')
      return
    }
    setStatus('')
    writeTransformFields(target, fields)
    deps.moved()
  }

  document.querySelectorAll<HTMLInputElement>(TRANSFORM_INPUTS).forEach((input) => {
    input.addEventListener('change', () => commitAxis(input))
    // Enter commits the way leaving the field does: blurring a changed field fires 'change' once.
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') input.blur()
    })
  })

  return { sync, syncTransform }
}
