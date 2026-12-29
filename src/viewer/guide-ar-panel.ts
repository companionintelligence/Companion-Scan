/** The same glass, button dimensions and controller-ray math as Scan's in-room editor. */
import * as THREE from 'three'
import { paintGlass, paintKey } from '../ar/xr-panel-glass.ts'
import { PANEL_PX, PANEL_SIZE_M, panelPlacement, rayPanelHit, type PanelPlacement } from '../ar/xr-panel-layout.ts'

export const arKeys = [
  { action: 'talk', label: 'Talk / interrupt', x: 40, y: 310, w: 430, h: 108 },
  { action: 'stop', label: 'Stop voice', x: 490, y: 310, w: 350, h: 108 },
  { action: 'move', label: 'Move guide', x: 40, y: 440, w: 430, h: 108 },
  { action: 'exit', label: 'Exit AR', x: 490, y: 440, w: 350, h: 108 },
] as const

type Action = typeof arKeys[number]['action']

// Set the panel beside the guide. A fixed card lets a controller or a hand
// target a button without a head-locked UI following every small movement.
export function guidePanelPlacement(viewer: XRRigidTransform): PanelPlacement {
  const panel = panelPlacement({ position: viewer.position, rotation: viewer.orientation }, 0.85, 0.17)
  panel.position.x += 0.36 * Math.cos(panel.yaw)
  panel.position.z -= 0.36 * Math.sin(panel.yaw)
  panel.yaw -= 0.39
  return panel
}

export function guidePanelHit(ray: XRRigidTransform, card: PanelPlacement) {
  const matrix = ray.matrix
  const direction = { x: -matrix[8], y: -matrix[9], z: -matrix[10] }
  const hit = rayPanelHit(ray.position, direction, card)
  if (!hit) return null
  const x = hit.u * PANEL_PX.width
  const y = hit.v * PANEL_PX.height
  const key = arKeys.find(k => x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h)
  return { action: key?.action, direction, distance: hit.distance }
}

export function guidePanel(scene: THREE.Scene) {
  const canvas = document.createElement('canvas')
  const { width, height } = PANEL_PX
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.generateMipmaps = false
  map.minFilter = THREE.LinearFilter
  const card = new THREE.Mesh(
    new THREE.PlaneGeometry(PANEL_SIZE_M.width, PANEL_SIZE_M.height),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false }),
  )
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.006, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x64ffce, depthTest: false, depthWrite: false, transparent: true }))
  card.visible = dot.visible = false
  card.renderOrder = 1000
  dot.renderOrder = 1001
  scene.add(card, dot)
  let placement: PanelPlacement | undefined
  let last = ''
  return {
    reset() {
      placement = undefined
      card.visible = dot.visible = false
    },
    hit(ray: XRRigidTransform) {
      return placement ? guidePanelHit(ray, placement) : null
    },
    draw(viewer: XRRigidTransform, rays: Iterable<XRRigidTransform>, hint: string, status: string, moving: boolean) {
      if (!placement || card.position.distanceTo(viewer.position) > 1.75) {
        placement = guidePanelPlacement(viewer)
        card.position.copy(placement.position)
        card.rotation.y = placement.yaw
        card.visible = true
      }
      dot.visible = false
      let hover: Action | undefined
      for (const ray of rays) {
        const target = guidePanelHit(ray, placement)
        if (!target) continue
        dot.visible = true
        dot.position.copy(ray.position).addScaledVector(target.direction, target.distance)
        hover = target.action
        if (hover) break
      }
      const key = JSON.stringify([hint, status, moving, hover])
      if (key === last) return
      last = key
      paintGlass(ctx, 295)
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#79edd6'
      ctx.font = '700 38px sans-serif'
      ctx.fillText('Scan  /  Room guide', 40, 60)
      ctx.fillStyle = 'white'
      ctx.font = '600 34px sans-serif'
      ctx.fillText(hint, 40, 121, width - 80)
      ctx.font = '500 31px sans-serif'
      ctx.fillStyle = '#c5e8dc'
      let line = ''
      let y = 183
      for (const word of status.slice(0, 240).split(/\s+/)) {
        if (line && ctx.measureText(line + ' ' + word).width > width - 80) {
          ctx.fillText(line, 40, y, width - 80)
          y += 43
          line = ''
          if (y > 270) break
        }
        line += (line ? ' ' : '') + word
      }
      if (line) ctx.fillText(line, 40, y, width - 80)
      for (const button of arKeys) {
        const primary = button.action === (moving ? 'move' : 'talk')
        paintKey(ctx, button, hover === button.action, { primary })
        ctx.font = '600 37px sans-serif'
        ctx.fillStyle = primary ? '#06262d' : 'white'
        ctx.textAlign = 'center'
        ctx.fillText(button.label, button.x + button.w / 2, button.y + button.h / 2)
      }
      map.needsUpdate = true
    },
    dispose() {
      map.dispose()
      for (const mesh of [card, dot]) {
        mesh.removeFromParent()
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
    },
  }
}
