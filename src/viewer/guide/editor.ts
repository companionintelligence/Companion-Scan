import * as THREE from 'three'
import { mountGuide } from './panel.ts'
import { el, button } from './dom.ts'
import { honestReply } from './honestReply.ts'
import { urgentReply } from './urgentReply.ts'

interface Editor {
  current(): boolean
  camera: THREE.Camera
  target(): THREE.Vector3
  updateCamera(): void
  scans(): string[]
  exit(): void
}

/** A transient scene object. Only attach during the interactive render pass so
 * it never appears in a project export, picking pass, save, or measured bounds. */
export function openEditorGuide(host: Editor) {
  const panel = el('aside', 'sg-live')
  panel.setAttribute('aria-label', 'Scan guide')
  document.body.append(panel)
  const root = new THREE.Group()
  const mount = new THREE.Group()
  mount.add(root)
  const place = () => {
    const target = host.target(),
      camera = host.camera
    const radius = camera.position.distanceTo(target)
    const left = new THREE.Vector3(-1, 0, 0).applyQuaternion(camera.quaternion)
    left.y = 0
    mount.position.copy(target).addScaledVector(left.normalize(), Math.min(1.2, radius * 0.21))
    mount.position.y -= 0.82
  }
  place()
  const guide = mountGuide({
    root,
    panel,
    current: host.current,
    exit: host.exit,
    localAnswer(question) {
      const safe = urgentReply(question)?.response ?? honestReply(question)
      if (safe) return safe
      const scans = host.scans()
      const summary = scans.length
        ? 'In view: ' +
          scans
            .slice(0, 6)
            .map((name) => name.slice(0, 90))
            .join(', ') +
          '.'
        : 'No visible scan is selected.'
      if (/\b(compare|moved|change|changed|visits?|memory)\b/i.test(question))
        return 'Open the pair in Memory, choose the visit workspace and open Scan editor. I need both reviewed visits to compare measurements.'
      if (/\b(place|headset|real world|ar)\b/i.test(question))
        return 'On a supported headset, choose Place in my room. Aim at the floor and select a point. Placement lasts for this session.'
      return (
        summary +
        ' Orbit to frame the room, then choose Move here. For saved context, open the two visits from Memory.'
      )
    },
  })
  let returnView: { eye: THREE.Vector3; target: THREE.Vector3 } | undefined
  const face = button('Face guide', () => {
    if (!host.current()) return
    const eye = host.camera.position,
      target = host.target()
    if (returnView) {
      eye.copy(returnView.eye)
      target.copy(returnView.target)
      returnView = undefined
      face.textContent = 'Face guide'
    } else {
      returnView = { eye: eye.clone(), target: target.clone() }
      const direction = eye.clone().sub(mount.position)
      direction.y = 0
      if (direction.lengthSq() < 1e-6) direction.z = 1
      target.copy(mount.position).y += 1.32
      eye.copy(target).addScaledVector(direction.normalize(), 1.65).y += 0.12
      face.textContent = 'Back to scan'
    }
    host.updateCamera()
  })
  const placement = el('div', 'sg-row')
  placement.append(face, button('Move here', place))
  panel.querySelector('.sg-head')?.after(placement)
  let previous = performance.now()
  return {
    draw(scene: THREE.Scene, now: number) {
      if (!host.current()) {
        host.exit()
        return
      }
      if (guide.immersive()) return
      const p = mount.position,
        c = host.camera.position
      mount.rotation.y = Math.atan2(c.x - p.x, c.z - p.z)
      guide.frame(now, Math.min(0.1, (now - previous) / 1000))
      previous = now
      scene.add(mount)
    },
    after() {
      mount.removeFromParent()
    },
    dispose() {
      guide.dispose()
      mount.removeFromParent()
    },
  }
}
