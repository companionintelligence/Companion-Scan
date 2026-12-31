/** Guide placement and optional Memory room calibration. The runtime owns passthrough, Scan never reads its pixels. */
import * as THREE from 'three'
import { ANCHORS_FEATURE, createWebXRAnchors } from '../ar/anchors.ts'
import { RUNTIME_ANCHOR_STORE_KEY } from '../shared/storage-keys.ts'
import { guideRoomSession, type GuideARRoom } from './guide-ar-room.ts'
import { proposalLayer } from './guide/proposalLayer.ts'
import { guidePanel } from './guide-ar-panel.ts'

export interface GuideARHost {
  actor: THREE.Object3D
  update(timeMs: number, dtSeconds: number): void
  onReady(session: XRSession): void
  onEnd(): void
  current(): boolean
  onTalk(): void
  onStop(): void
  status(): string
  overlay: HTMLElement
  room?: GuideARRoom
  /** A separately requested room scan. Never enable mesh access for guide placement. */
  capture?(frame: XRFrame, floor: XRReferenceSpace): string | void
  captureLost?(): void
}

export async function canPlaceGuide(): Promise<boolean> {
  try {
    return !!(await globalThis.navigator?.xr?.isSessionSupported('immersive-ar'))
  } catch {
    return false
  }
}

/** A hit is a candidate for user placement, not evidence of scan alignment.
 * Reject walls, nearby tabletops, distant hits and invalid or lost tracking. */
export function guideFooting(
  viewer: ArrayLike<number>,
  hit: ArrayLike<number> | undefined,
  floor: number | undefined,
): THREE.Vector3 | null {
  const eye = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(viewer))
  const feet = new THREE.Vector3()
  if (hit) {
    if (!(hit[5] > 0.92 && hit[5] <= 1.001)) return null
    feet.set(hit[12], hit[13], hit[14])
    if (floor !== undefined && !(Math.abs(feet.y - floor) < 0.2)) return null
  } else {
    // Where surface hit testing is unavailable, project the centre ray to
    // the XR runtime's floor. Never guess a height from a local-only pose.
    if (floor === undefined || !(viewer[9] > 0.05)) return null
    const distance = (eye.y - floor) / viewer[9]
    feet.set(eye.x - distance * viewer[8], floor, eye.z - distance * viewer[10])
  }
  const height = eye.y - feet.y
  const range = Math.hypot(eye.x - feet.x, eye.z - feet.z)
  return height > 0.7 && height < 2.5 && range >= 1 && range <= 5 ? feet : null
}

// A guide is never a child of an exported scan. Borrow only the display
// object, preserving its editor transformation and ownership on every exit.
export function borrowGuide(actor: THREE.Object3D, scene: THREE.Scene) {
  const parent = actor.parent
  const position = actor.position.clone()
  const rotation = actor.quaternion.clone()
  const scale = actor.scale.clone()
  const visible = actor.visible
  scene.add(actor)
  actor.visible = false
  actor.scale.setScalar(1)
  actor.quaternion.identity()
  return () => {
    if (actor.parent !== scene) return
    actor.removeFromParent()
    actor.position.copy(position)
    actor.quaternion.copy(rotation)
    actor.scale.copy(scale)
    actor.visible = visible
    parent?.add(actor)
  }
}

function roomLights(scene: THREE.Scene) {
  scene.add(new THREE.HemisphereLight(0xe4f4ff, 0x927775, 1.45))
  for (const [colour, power, x, y, z] of [
    [0xffeee0, 2.25, -2, 3, 3],
    [0xe6f7ff, 1.25, 3, 0.5, 1],
    [0xb4ebff, 2.1, 1.2, 1.6, -1.7],
  ]) {
    const lamp = new THREE.DirectionalLight(colour, power)
    lamp.position.set(x, y, z)
    scene.add(lamp)
  }
}

export async function startGuideAR(host: GuideARHost): Promise<void> {
  const { room, capture } = host
  const current = () => host.current() && (!room || room.current())
  if (room && capture) throw new Error('Capture and placement are separate sessions.')
  if (!navigator.xr || !current()) throw new Error('AR is unavailable for this scan.')
  // Call directly in the tap. Do not await a model download or capability check here.
  const session = await navigator.xr.requestSession('immersive-ar', {
    optionalFeatures: [
      ...(capture ? [] : ['hit-test']),
      'local-floor',
      'dom-overlay',
      ...(room ? [ANCHORS_FEATURE] : []),
      ...(capture ? ['mesh-detection', 'plane-detection'] : []),
    ],
    domOverlay: { root: host.overlay },
  })
  const events = new AbortController()
  const { signal } = events
  let renderer: THREE.WebGLRenderer | undefined
  let panel: ReturnType<typeof guidePanel> | undefined
  let restore: (() => void) | undefined
  let source: XRHitTestSource | undefined
  let ending = false
  let anchors: ReturnType<typeof createWebXRAnchors> = null
  let calibration: ReturnType<typeof guideRoomSession> | undefined
  let layout: ReturnType<typeof proposalLayer> | undefined
  let displayLayout = true
  let capturing = false
  const invalidateCapture = () => {
    if (!capturing) return
    capturing = false
    host.captureLost?.()
  }
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.145, 0.165, 48),
    new THREE.MeshBasicMaterial({ color: 0x64ffce, side: THREE.DoubleSide }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.visible = false
  const finish = () => {
    if (signal.aborted) return
    const stopVoice = !ending
    ending = true
    events.abort()
    renderer?.setAnimationLoop(null)
    layout?.dispose()
    calibration?.dispose()
    anchors?.dispose()
    restore?.()
    try {
      source?.cancel()
    } catch {
      /* A closed runtime may already have released the source. */
    }
    panel?.dispose()
    ring.geometry.dispose()
    ring.material.dispose()
    renderer?.dispose()
    if (renderer && !renderer.getContext().isContextLost()) renderer.forceContextLoss()
    if (stopVoice) host.onStop()
    host.onEnd()
  }
  const exit = () => {
    if (ending) return
    ending = true
    layout?.place(null)
    host.onStop()
    void session.end().then(finish, finish)
  }
  session.addEventListener('end', finish, { once: true })
  window.addEventListener('pagehide', exit, { signal })
  try {
    if (!current()) return exit()
    if (session.environmentBlendMode === 'opaque') throw new Error('This device cannot show passthrough.')
    host.onReady(session)
    if (ending || !current()) return exit()
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    scene.add(camera, ring)
    roomLights(scene)
    const controls = (panel = guidePanel(scene, !!capture))
    const gl = (renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true }))
    gl.setClearColor(0x000000, 0)
    gl.domElement.addEventListener('webglcontextlost', exit, { signal })
    gl.xr.enabled = true
    gl.xr.setReferenceSpaceType('local')
    await gl.xr.setSession(session)
    if (ending || !current()) return exit()
    const reference = gl.xr.getReferenceSpace()
    if (!reference) throw new Error('No local tracking frame.')
    const viewer = await session.requestReferenceSpace('viewer')
    const floor = await session.requestReferenceSpace('local-floor').catch(() => undefined)
    if (ending || !current()) return exit()
    try {
      if (!capture) source = await session.requestHitTestSource?.({ space: viewer })
    } catch {
      /* Use tracked floor below. */
    }
    if (ending || !current()) {
      source?.cancel()
      return exit()
    }
    if (!source && !floor) throw new Error('Guide placement requires floor tracking or surface hit tests.')
    if ((room || capture) && !floor) throw new Error('Room alignment requires tracked floor.')
    if (room) {
      anchors = createWebXRAnchors(session)
      calibration = guideRoomSession(room, anchors)
      window.addEventListener(
        'storage',
        (event) => {
          if (event.key === null || event.key === RUNTIME_ANCHOR_STORE_KEY) calibration?.storageChanged()
        },
        { signal },
      )
      if (room.proposal) {
        layout = proposalLayer(scene, 'passthrough')
        layout.replace(room.proposal)
      }
    }
    restore = borrowGuide(host.actor, scene)
    let moving = !capture
    let captureFloor: number | undefined
    let previous = 0
    let candidate: THREE.Vector3 | null = null
    let lastHit = 0
    let projected = false
    const eye = new THREE.Vector3()
    const reset = () => {
      if (ending) return
      if (capturing) {
        invalidateCapture()
        exit()
        return
      }
      layout?.place(null)
      calibration?.lost()
      candidate = null
      controls.reset()
      ring.visible = host.actor.visible = false
      moving = !capture
    }
    reference.addEventListener('reset', reset, { signal })
    floor?.addEventListener('reset', reset, { signal })
    session.addEventListener(
      'visibilitychange',
      () => {
        if (session.visibilityState !== 'visible') {
          host.onStop()
          reset()
        } else anchors?.noteResumed()
      },
      { signal },
    )
    session.addEventListener('squeeze', () => controls.reset(), { signal })
    host.overlay.addEventListener(
      'beforexrselect',
      (event) => {
        if (event.target instanceof Element && event.target.closest('button, input, select, a'))
          event.preventDefault()
      },
      { signal },
    )
    session.addEventListener(
      'select',
      (event) => {
        if (ending || session.visibilityState !== 'visible') return
        if (!current() || (calibration && !calibration.current())) return exit()
        const ray = event.frame.getPose(event.inputSource.targetRaySpace, reference)
        if (!ray) return
        const target = controls.hit(ray.transform)
        if (target) {
          switch (target.action) {
            case 'talk':
              host.onTalk()
              break
            case 'stop':
              host.onStop()
              break
            case 'move':
              calibration?.move()
              moving = true
              candidate = null
              break
            case 'layout':
              if (calibration?.proposalTransform()) displayLayout = !displayLayout
              break
            case 'remember':
              calibration?.remember()
              candidate = null
              break
            case 'forget':
              void calibration?.forget()
              candidate = null
              break
            case 'exit':
              exit()
              break
          }
          return
        }
        if (!moving || !candidate || performance.now() - lastHit > 250) return
        if (calibration) {
          calibration.select(candidate)
          candidate = null
          ring.visible = false
          return
        }
        const actor = host.actor
        actor.position.copy(candidate)
        actor.rotation.set(0, Math.atan2(eye.x - candidate.x, eye.z - candidate.z), 0)
        actor.visible = true
        moving = ring.visible = false
        candidate = null
      },
      { signal },
    )
    gl.setAnimationLoop((time, frame) => {
      if (!frame || ending) return
      if (!current() || (calibration && !calibration.current())) {
        invalidateCapture()
        return exit()
      }
      if (session.visibilityState !== 'visible') return
      try {
        const pose = frame.getViewerPose(reference)
        if (!pose || pose.emulatedPosition) {
          reset()
          gl.clear()
          return
        }
        eye.copy(pose.transform.position)
        const floorPose = floor ? frame.getPose(floor, reference) : undefined
        const floorY =
          floorPose &&
          (!(room || capture) || !floorPose.emulatedPosition) &&
          Number.isFinite(floorPose.transform.position.y)
            ? floorPose.transform.position.y
            : undefined
        let captureText: string | void = undefined
        if (capture && floor) {
          if (
            floorY === undefined ||
            (captureFloor !== undefined && Math.abs(floorY - captureFloor) > 0.08)
          ) {
            reset()
            if (ending) return
            captureText = 'Waiting for floor tracking'
          } else {
            captureFloor ??= floorY
            capturing = true
            captureText = capture(frame, floor)
          }
        }
        let layoutStatus: 'shown' | 'hidden' | undefined
        if (calibration) {
          anchors?.onFrame(frame, reference, time)
          const tracked = calibration.track(floorY)
          if (layout) {
            const registered = tracked ? calibration.proposalTransform() : null
            layout.place(displayLayout ? registered : null)
            if (registered) layoutStatus = displayLayout ? 'shown' : 'hidden'
          }
          const feet = tracked && calibration.feet()
          host.actor.visible = !!feet
          if (feet) {
            host.actor.position.copy(feet)
            host.actor.rotation.set(0, Math.atan2(eye.x - feet.x, eye.z - feet.z), 0)
          }
          moving = tracked && calibration.needsPoint()
          if (!moving) {
            candidate = null
            ring.visible = false
          }
        }
        if (moving) {
          const hit = source ? frame.getHitTestResults(source)[0]?.getPose(reference) : undefined
          // Some headsets expose hit tests before a room mesh exists. In
          // that case mark an estimate from the tracked floor explicitly.
          // Reject a wall or table hit rather than projecting through it.
          projected = !hit
          candidate = guideFooting(pose.transform.matrix, hit?.transform.matrix, floorY)
          if (
            candidate &&
            calibration &&
            (floorY === undefined || Math.abs(candidate.y - floorY) > 0.1 || hit?.emulatedPosition)
          )
            candidate = null
          ring.visible = !!candidate
          if (candidate) {
            lastHit = performance.now()
            ring.position.copy(candidate)
            ring.position.y += 0.01
          }
        }
        const rays: XRRigidTransform[] = []
        for (const input of session.inputSources) {
          const ray = frame.getPose(input.targetRaySpace, reference)
          if (ray) rays.push(ray.transform)
        }
        const instruction = moving
          ? candidate
            ? projected
              ? 'Estimated floor · select to place'
              : 'Select to place at the ring'
            : 'Look down at open floor 1–5 m away'
          : 'Placed for this session · squeeze to recenter'
        const hint =
          captureText || calibration?.hint() || (capture ? 'Looking for mapped surfaces…' : instruction)
        const estimated = projected && candidate ? 'Estimated floor. ' : ''
        const status = calibration
          ? estimated + [calibration.detail(), host.status()].join(' ')
          : host.status()
        controls.draw(
          pose.transform,
          rays,
          hint,
          status,
          moving,
          calibration?.prompt(),
          calibration?.moveLabel(),
          calibration?.forgetLabel(),
          layoutStatus,
          calibration?.canRemember(),
        )
        if (host.actor.visible) host.update(time, previous ? Math.min(0.1, (time - previous) / 1000) : 0)
        previous = time
        gl.render(scene, camera)
      } catch {
        invalidateCapture()
        exit()
      }
    })
  } catch (error) {
    if (!ending) {
      await session.end().catch(() => {})
      finish()
      throw error
    }
  }
}
