/** Saved scene annotations in a headset or a session-only WebXR preview. */
import * as THREE from 'three'
import { MIN_POINT_SEPARATION_M, twoPointSeparationM, twoPointToProjectTransform } from '../world/geo.ts'
import { twoPointToleranceM, verifyTwoPoint } from '../world/frame-fit.ts'
import type { Vec3 } from '../world/types.ts'
import type { SceneGraph, SceneGraphNode } from '../world/scene-graph.ts'
import { savedOverlays, type DisplayOverlay } from './scene-overlay.ts'
import { createVpsAlignment, type SceneVpsConfig } from './scene-vps.ts'

export function sameSpace(a: SceneGraphNode, b: SceneGraphNode) {
  const x = a.observations[0],
    y = b.observations[0]
  return x?.metric && y?.metric && (x.scanId === y.scanId || (x.placed && y.placed))
}

export function canAlign(a: SceneGraphNode, b: SceneGraphNode): boolean {
  return !!(
    a.id !== b.id &&
    ![a, b].some((n) => n.reviewRequired || n.stale || n.temporal) &&
    sameSpace(a, b) &&
    twoPointSeparationM(a.position, b.position) >= MIN_POINT_SEPARATION_M
  )
}

/** No scale fitting. Preserve gravity and reject inconsistent surface hits. Never persist this provisional pose. */
export function provisionalSceneToTracking(a: Vec3, b: Vec3, hitA: Vec3, hitB: Vec3) {
  const separationM = twoPointSeparationM(hitA, hitB)
  const storedSeparationM = twoPointSeparationM(a, b)
  const heightResidual = Math.abs(hitB.y - hitA.y - (b.y - a.y))
  if (
    !(
      storedSeparationM >= MIN_POINT_SEPARATION_M &&
      separationM >= MIN_POINT_SEPARATION_M &&
      heightResidual <= twoPointToleranceM() &&
      verifyTwoPoint({ separationM, storedSeparationM }).status === 'provisional'
    )
  )
    return null
  return new THREE.Matrix4()
    .fromArray(twoPointToProjectTransform(hitA, hitB))
    .invert()
    .multiply(new THREE.Matrix4().fromArray(twoPointToProjectTransform(a, b)))
}

function card(title: string, detail: string, widthM: number) {
  const canvas = document.createElement('canvas')
  canvas.width = 720
  canvas.height = detail ? 202 : 118
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#092530'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#8ae8d4'
  ctx.fillRect(0, 0, 12, canvas.height)
  const text = (value: string, y: number, size: number) => {
    ctx.font = '600 ' + size + 'px sans-serif'
    let line = value
    while (line.length > 0 && ctx.measureText(line).width > 624) line = line.slice(0, -1)
    ctx.fillText(line + (line.length < value.length ? '…' : ''), 36, y)
  }
  ctx.fillStyle = '#fff'
  text(title, 76, 48)
  ctx.fillStyle = '#9de8df'
  if (detail) text(detail, 155, 38)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.SpriteMaterial({ map, depthWrite: false })
  const sprite = new THREE.Sprite(material)
  sprite.scale.set(widthM, (widthM * canvas.height) / canvas.width, 1)
  return sprite
}

function free(sprite: THREE.Sprite) {
  sprite.removeFromParent()
  sprite.material.map?.dispose()
  sprite.material.dispose()
}

/** A common renderer for VR and AR. No unreviewed, removed or stale dashboard is drawn. */
export function sceneCards(overlays: DisplayOverlay[]) {
  const group = new THREE.Group()
  group.name = 'Scene overlays'
  const cards = overlays.map((o) => {
    const sprite = card(o.title, o.detail, 0.52)
    sprite.position.copy(o.position)
    group.add(sprite)
    return sprite
  })
  return {
    group,
    dispose() {
      group.removeFromParent()
      cards.forEach(free)
    },
  }
}

export async function startSceneAR(
  graph: SceneGraph,
  a: SceneGraphNode,
  mode: SceneGraphNode | SceneVpsConfig,
  onReady: (session: XRSession) => void,
) {
  const vps = 'scanId' in mode
  const overlays = savedOverlays(graph).filter((row) => sameSpace(a, row.node) && (vps || sameSpace(mode, row.node)))
  if (
    !navigator.xr ||
    !overlays.length ||
    a.stale ||
    a.temporal ||
    a.reviewRequired ||
    (vps ? mode.version !== graph.version || mode.scanId !== a.observations[0]?.scanId : !canAlign(a, mode))
  )
    throw new Error('Select a current reference in the same space as the overlays.')
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: vps ? ['camera-access'] : ['hit-test'],
  })
  let ended = false
  let renderer: THREE.WebGLRenderer | undefined
  let source: XRHitTestSource | null = null
  let locator: ReturnType<typeof createVpsAlignment> | undefined
  let prompt: THREE.Sprite | undefined
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const cards = sceneCards(overlays)
  cards.group.visible = false
  const pointer = new THREE.Mesh(
    new THREE.SphereGeometry(0.022, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0x75f9e0 }),
  )
  pointer.visible = false
  scene.add(cards.group, pointer, camera)
  const cleanup = () => {
    if (ended) return
    ended = true
    renderer?.setAnimationLoop(null)
    locator?.dispose()
    if (prompt) free(prompt)
    cards.dispose()
    pointer.geometry.dispose()
    pointer.material.dispose()
    renderer?.dispose()
    renderer?.forceContextLoss()
  }
  session.addEventListener('end', cleanup, { once: true })
  onReady(session)
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true })
    renderer.xr.enabled = true
    renderer.xr.setReferenceSpaceType('local')
    await renderer.xr.setSession(session)
    if (ended) return
    const reference = renderer.xr.getReferenceSpace()
    if (!reference) throw new Error('No local tracking frame.')
    const say = (title: string, detail: string) => {
      if (ended) return
      if (prompt) free(prompt)
      prompt = card(title, detail, 1.04)
      prompt.position.set(0, 0.32, -1.32)
      camera.add(prompt)
    }
    const show = (alignment: THREE.Matrix4 | null) => {
      if (ended) return
      cards.group.visible = !!alignment
      if (!alignment) return
      cards.group.matrixAutoUpdate = false
      cards.group.matrix.copy(alignment)
      cards.group.matrixWorldNeedsUpdate = true
    }
    if (vps) {
      const alignment = (locator = createVpsAlignment(renderer, reference, mode, say, show))
      const reset = () => {
        if (ended) return
        show(null)
        alignment.reset()
      }
      reference.addEventListener('reset', reset)
      session.addEventListener('visibilitychange', () => {
        if (session.visibilityState !== 'visible') reset()
      })
      session.addEventListener('select', () => {
        if (!ended && session.visibilityState === 'visible') alignment.select()
      })
      renderer.setAnimationLoop((time, frame) => {
        if (ended || !frame || !renderer || session.visibilityState !== 'visible') return
        alignment.frame(time, frame)
        renderer.render(scene, camera)
      })
      return
    }
    const b = mode
    const viewer = await session.requestReferenceSpace('viewer')
    if (ended) return
    source = (await session.requestHitTestSource?.({ space: viewer })) ?? null
    if (!source) throw new Error('Hit testing unavailable.')
    if (ended) return
    let first: THREE.Vector3 | null = null
    const instruction = () => say('1 / 2 · ' + a.label, 'Tap when the dot is on the center')
    const restart = () => {
      cards.group.visible = false
      pointer.visible = false
      first = null
      instruction()
    }
    instruction()
    reference.addEventListener('reset', restart)
    session.addEventListener('select', () => {
      if (ended) return
      if (cards.group.visible) {
        restart()
        return
      }
      if (!pointer.visible) return
      if (!first) {
        first = pointer.position.clone()
        pointer.visible = false
        say('2 / 2 · ' + b.label, 'Tap the center of the second landmark')
        return
      }
      const alignment = provisionalSceneToTracking(a.position, b.position, first, pointer.position)
      if (!alignment) {
        restart()
        say('Spacing changed. Start again.', '1 / 2 · ' + a.label)
        return
      }
      show(alignment)
      pointer.visible = false
      say('Approximate alignment', 'Tap to realign · exit AR to finish')
    })
    renderer.setAnimationLoop((_time, frame) => {
      if (ended || !frame || !source || !renderer) return
      if (!cards.group.visible) {
        const hit = frame.getHitTestResults(source)[0]?.getPose(reference)
        pointer.visible = !!hit
        if (hit) pointer.position.copy(hit.transform.position)
      }
      renderer.render(scene, camera)
    })
  } catch (error) {
    if (!ended) await session.end().catch(() => {})
    cleanup()
    throw error
  }
}
