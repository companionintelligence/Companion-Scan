/** The same glass, button dimensions and controller-ray math as Scan's in-room editor. */
import * as THREE from 'three'
import type { RoomPrompt } from './guide-ar-room.ts'
import { paintGlass, paintKey } from '../ar/xr-panel-glass.ts'
import {
  PANEL_PX,
  PANEL_SIZE_M,
  panelPlacement,
  rayPanelHit,
  type PanelPlacement,
} from '../ar/xr-panel-layout.ts'

export const arKeys = [
  { action: 'talk', label: 'Talk / interrupt', x: 40, y: 310, w: 430, h: 108 },
  { action: 'stop', label: 'Stop voice', x: 490, y: 310, w: 350, h: 108 },
  { action: 'move', label: 'Move guide', x: 40, y: 440, w: 430, h: 108 },
  { action: 'exit', label: 'Exit AR', x: 490, y: 440, w: 350, h: 108 },
] as const

export const anchorKeys = [
  arKeys[0],
  arKeys[1],
  { ...arKeys[2], w: 255 },
  { action: 'forget', label: 'Forget anchors', x: 310, y: 440, w: 295, h: 108 },
  { ...arKeys[3], x: 620, w: 220 },
] as const
const proposalRow = [
  { ...arKeys[0], w: 340 },
  { ...arKeys[1], x: 395, w: 172, label: 'Stop' },
  { action: 'layout', label: 'Hide layout', x: 582, y: 310, w: 258, h: 108 },
] as const
const layoutKeys = [...proposalRow, arKeys[2], arKeys[3]]
const layoutAnchorKeys = [...proposalRow, anchorKeys[2], anchorKeys[3], anchorKeys[4]]
type Action = (typeof layoutAnchorKeys)[number]['action']
function keys(canForget: boolean, layout: boolean) {
  if (layout) return canForget ? layoutAnchorKeys : layoutKeys
  return canForget ? anchorKeys : arKeys
}

// Set the panel beside the guide. A fixed card lets a controller or a hand
// target a button without a head-locked UI following every small movement.
export function guidePanelPlacement(viewer: XRRigidTransform): PanelPlacement {
  const panel = panelPlacement({ position: viewer.position, rotation: viewer.orientation }, 0.85, 0.17)
  panel.position.x += 0.36 * Math.cos(panel.yaw)
  panel.position.z -= 0.36 * Math.sin(panel.yaw)
  panel.yaw -= 0.39
  return panel
}

export function guidePanelHit(
  ray: XRRigidTransform,
  card: PanelPlacement,
  canForget = false,
  layout = false,
) {
  const matrix = ray.matrix
  const direction = { x: -matrix[8], y: -matrix[9], z: -matrix[10] }
  const hit = rayPanelHit(ray.position, direction, card)
  if (!hit) return null
  const x = hit.u * PANEL_PX.width
  const y = hit.v * PANEL_PX.height
  const key = keys(canForget, layout).find((k) => x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h)
  return { action: key?.action, direction, distance: hit.distance }
}

// Keep the active point in the same top-down frame as the editor. Never draw
// an unverified control point as a marker in passthrough.
function schematic(ctx: CanvasRenderingContext2D, { marks, index }: RoomPrompt) {
  const left = Math.min(...marks.map(([x]) => x)),
    top = Math.min(...marks.map(([, z]) => z))
  const factor = 145 / Math.max(...marks.map(([x]) => x - left), ...marks.map(([, z]) => z - top))
  const points = marks.map(([x, z]) => [650 + factor * (x - left), 82 + factor * (z - top)])
  ctx.beginPath()
  for (const [x, y] of points) ctx.lineTo(x, y)
  ctx.closePath()
  ctx.strokeStyle = '#87bbae'
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.font = 'bold 28px sans-serif'
  ctx.textAlign = 'center'
  for (const [i, [x, y]] of points.entries()) {
    ctx.beginPath()
    ctx.arc(x, y, 20, 0, 2 * Math.PI)
    ctx.fillStyle = i === index ? '#ffe095' : '#a3d7cf'
    ctx.fill()
    ctx.fillStyle = '#06262d'
    ctx.fillText(String(i + 1), x, y + 10)
  }
}

export function guidePanel(scene: THREE.Scene, capture = false) {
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
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(0.006, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x64ffce, depthTest: false, depthWrite: false, transparent: true }),
  )
  card.visible = dot.visible = false
  card.renderOrder = 1000
  dot.renderOrder = 1001
  scene.add(card, dot)
  let placement: PanelPlacement | undefined
  let last = ''
  let canForget = false
  let canRemember = false
  let hasLayout = false
  function hit(ray: XRRigidTransform) {
    if (!placement) return null
    const target = guidePanelHit(ray, placement, canForget, hasLayout)
    if (capture && target?.action !== 'exit') return null
    if (canRemember && target?.action === 'forget') return { ...target, action: 'remember' as const }
    return target
  }
  return {
    reset() {
      placement = undefined
      card.visible = dot.visible = false
    },
    hit,
    draw(
      viewer: XRRigidTransform,
      rays: Iterable<XRRigidTransform>,
      hint: string,
      status: string,
      moving: boolean,
      prompt?: RoomPrompt,
      moveLabel?: string,
      forgetLabel?: string,
      layout?: 'shown' | 'hidden',
      remember = false,
    ) {
      canRemember = remember && !forgetLabel
      canForget = !!forgetLabel || canRemember
      hasLayout = !!layout
      if (!placement || card.position.distanceTo(viewer.position) > 1.75) {
        placement = guidePanelPlacement(viewer)
        card.position.copy(placement.position)
        card.rotation.y = placement.yaw
        card.visible = true
      }
      dot.visible = false
      let hover: Action | undefined
      for (const ray of rays) {
        const target = hit(ray)
        if (!target) continue
        dot.visible = true
        dot.position.copy(ray.position).addScaledVector(target.direction, target.distance)
        hover = target.action === 'remember' ? 'forget' : target.action
        if (hover) break
      }
      const key = JSON.stringify([
        hint,
        status,
        moving,
        hover,
        prompt?.index,
        moveLabel,
        forgetLabel,
        layout,
        canRemember,
      ])
      if (key === last) return
      last = key
      paintGlass(ctx, 295)
      if (prompt) schematic(ctx, prompt)
      const textWidth = prompt ? 550 : width - 80
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#79edd6'
      ctx.font = '700 38px sans-serif'
      ctx.fillText(
        capture ? 'Scan  /  Map the room' : layout ? 'What if  /  Proposed layout' : 'Scan  /  Room guide',
        40,
        60,
      )
      ctx.fillStyle = 'white'
      ctx.font = '600 34px sans-serif'
      ctx.fillText(hint, 40, 121, textWidth)
      ctx.font = '500 31px sans-serif'
      ctx.fillStyle = '#c5e8dc'
      let line = ''
      let y = 183
      const detail = capture
        ? 'Look around at the floor and walls. Exit AR to review the geometry before saving.'
        : status
      for (const word of detail.slice(0, 240).split(/\s+/)) {
        if (line && ctx.measureText(line + ' ' + word).width > textWidth) {
          ctx.fillText(line, 40, y, textWidth)
          y += 43
          line = ''
          if (y > 270) break
        }
        line += (line ? ' ' : '') + word
      }
      if (line) ctx.fillText(line, 40, y, textWidth)
      for (const button of keys(canForget, hasLayout)) {
        if (capture && button.action !== 'exit') continue
        const primary = button.action === (capture ? 'exit' : moving ? 'move' : 'talk')
        paintKey(ctx, button, hover === button.action, { primary })
        ctx.font = '600 37px sans-serif'
        ctx.fillStyle = primary ? '#06262d' : 'white'
        ctx.textAlign = 'center'
        ctx.fillText(
          button.action === 'forget' && canRemember
            ? 'Save anchor'
            : button.action === 'forget' && forgetLabel
              ? forgetLabel
              : button.action === 'move' && moveLabel
                ? moveLabel
                : button.action === 'layout' && layout === 'hidden'
                  ? 'Show layout'
                  : button.label,
          button.x + button.w / 2,
          button.y + button.h / 2,
          button.w - 12,
        )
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
