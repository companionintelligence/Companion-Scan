import { surfaceStream, type Appearance } from './surface-splats.ts'
import type { PinController } from './compare-pin.ts'
import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { splitScore } from './compare-framing.ts'
import type { Pair, Visit } from './compare-model.ts'

export type Mode = 'one' | 'two' | 'split' | 'combined'
async function decode(visit: Visit) {
  const image = new Image()
  const url = URL.createObjectURL(visit.proposal.texture)
  try {
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function compareStage(
  host: HTMLElement,
  pairs: Pair[],
  select: (label: string) => void,
  change: (mode: Mode) => void,
) {
  const reference = pairs[0].reference
  const visits = [reference, ...pairs.map((p) => p.moving)]
  const images = await Promise.all(visits.map(decode))
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  const canvas = renderer.domElement
  const camera = new T.PerspectiveCamera(55, 1, 0.002, 60)
  let controls = new OrbitControls(camera, canvas)
  const stage = new T.Group()
  const scene = new T.Scene()
  const holder = new T.Group()
  scene.add(holder)
  holder.add(stage)
  const layers = visits.map((visit, index) => {
    const group = new T.Group()
    if (index) {
      group.matrix.fromArray(pairs[index - 1].transform).transpose()
      group.matrixAutoUpdate = false
    }
    const texture = new T.Texture(images[index])
    texture.flipY = false
    texture.colorSpace = T.SRGBColorSpace
    texture.needsUpdate = true
    const color = new T.MeshBasicMaterial({ map: texture, side: T.DoubleSide })
    const mark = new T.MeshBasicMaterial({
      map: texture,
      side: T.DoubleSide,
      color: index ? 0xffb347 : 0x65ffce,
    })
    const faint = new T.MeshBasicMaterial({ map: texture, side: T.DoubleSide, color: 0x70777c })
    const meshes = visit.proposal.parts.map((part, i) => {
      const geometry = new T.BufferGeometry()
      geometry.setAttribute('position', new T.BufferAttribute(part.vertices, 3))
      geometry.setAttribute('uv', new T.BufferAttribute(part.uv, 2))
      const mesh = new T.Mesh(geometry, color)
      mesh.position.fromArray(part.position)
      mesh.userData.label = visit.labels.get(i)?.label
      group.add(mesh)
      return mesh
    })
    const highlight = (label: string) => {
      for (const mesh of meshes) mesh.material = !label ? color : mesh.userData.label === label ? mark : faint
    }
    stage.add(group)
    return {
      group,
      meshes, texture, parts: visit.proposal.parts,
      highlight,
      dispose() {
        for (const mesh of meshes) mesh.geometry.dispose()
        for (const material of [color, mark, faint]) material.dispose()
        texture.dispose()
      },
    }
  })
  const bounds = new T.Box3().setFromObject(stage)
  const span = bounds.getSize(new T.Vector3()).length()
  if (!Number.isFinite(span) || span < 1e-6) {
    layers.forEach((layer) => layer.dispose())
    controls.dispose()
    renderer.dispose()
    throw Error('Empty model')
  }
  stage.scale.setScalar(1 / span)
  stage.position.copy(bounds.getCenter(new T.Vector3())).multiplyScalar(-1 / span)
  let active = 1,
    mode: Mode = 'split',
    fraction = 0.5,
    closed = false,
    vr: XRSession | null = null
  type Preset = 'fit' | 'camera' | 'reference' | 'auto'
  let preset: Preset | 'free' = 'auto'
  const show = (index: number) => {
    layers.forEach((l, i) => {
      l.group.visible = i === index
    })
  }
  function draw() {
    if (closed || vr || !canvas.clientWidth) return
    const { x: w, y: h } = renderer.getSize(new T.Vector2())
    if (mode === 'combined') {
      layers.forEach((layer, i) => {
        layer.group.visible = i === 0 || i === active
      })
      renderer.render(scene, camera)
      return
    }
    if (mode !== 'split') {
      show(mode === 'two' ? 0 : active)
      renderer.render(scene, camera)
      return
    }
    // Keep the same projection, viewport and world transform in both halves.
    const cut = Math.round(w * fraction)
    renderer.setScissorTest(true)
    if (cut > 0) {
      show(active)
      renderer.setScissor(0, 0, cut, h)
      renderer.render(scene, camera)
    }
    if (cut < w) {
      show(0)
      renderer.setScissor(cut, 0, w - cut, h)
      renderer.render(scene, camera)
    }
    renderer.setScissorTest(false)
  }
  let style: Appearance = 'mesh'
  const stream = surfaceStream(layers, draw, n => {
    const counter = document.getElementById('detail-count')
    if (counter) counter.textContent = n ? n.toLocaleString() + ' surface splats · preview only' : ''
  })
  function refresh() {
    stream.set(style, mode === 'two' ? [0] : mode === 'one' ? [active] : [active, 0], Boolean(vr))
  }
  function poseFrom(index: number) {
    const view = visits[index].proposal.view!
    const group = layers[index].group
    camera.position.fromArray(view.eye).applyMatrix4(group.matrixWorld)
    controls.target.fromArray(view.target).applyMatrix4(group.matrixWorld)
    camera.up.fromArray(view.up).transformDirection(group.matrixWorld)
    const ratio = Math.max(1, view.aspect / camera.aspect)
    camera.fov = Math.min(
      165,
      T.MathUtils.radToDeg(2 * Math.atan(Math.tan(T.MathUtils.degToRad(view.fov / 2)) * ratio)),
    )
  }
  function score(index: number) {
    poseFrom(index)
    camera.lookAt(controls.target)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    const vp = new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    return splitScore(
      visits[active].proposal.parts,
      reference.proposal.parts,
      vp.clone().multiply(layers[active].group.matrixWorld),
      vp.multiply(layers[0].group.matrixWorld),
    )
  }
  function reset(kind: Preset) {
    if (vr) return
    preset = kind
    stage.updateWorldMatrix(true, true)
    let index = kind === 'reference' ? 0 : active
    if (
      kind === 'auto' &&
      reference.proposal.view &&
      (!visits[active].proposal.view || score(0) > score(active))
    )
      index = 0
    if (visits[index].proposal.view && kind !== 'fit') {
      poseFrom(index)
    } else {
      const pose = reference.proposal.view
      camera.up.fromArray(pose?.up ?? [0, 1, 0])
      controls.target.set(0, 0, 0)
      camera.fov = 50
      camera.position.copy(
        new T.Vector3(...(pose?.eye ?? [0, 0, 1]))
          .sub(new T.Vector3(...(pose?.target ?? [0, 0, 0])))
          .normalize(),
      )
      camera.position
        .addScaledVector(camera.up, 0.33)
        .normalize()
        .multiplyScalar(1.3 / Math.min(1, camera.aspect))
    }
    // OrbitControls caches camera.up when constructed. The source views may have different roll.
    const target = controls.target.clone()
    controls.dispose()
    controls = new OrbitControls(camera, canvas)
    controls.target.copy(target)
    controls.minDistance = 0.001
    controls.maxDistance = Math.max(18, camera.position.distanceTo(target) * 2)
    controls.addEventListener('start', () => {
      preset = 'free'
    })
    controls.addEventListener('change', () => { stream.interact(); draw() })
    camera.updateProjectionMatrix()
    controls.update()
    draw()
  }
  function layout() {
    if (vr || closed || !host.clientWidth || !host.clientHeight) return
    renderer.setSize(host.clientWidth, host.clientHeight, false)
    camera.aspect = host.clientWidth / host.clientHeight
    camera.updateProjectionMatrix()
    if (preset === 'free') draw()
    else reset(preset)
  }
  const down = new T.Vector2()
  canvas.onpointerdown = (e) => down.set(e.clientX, e.clientY)
  canvas.onpointerup = (e) => {
    if (vr || !e.isPrimary || down.distanceTo(new T.Vector2(e.clientX, e.clientY)) > 5) return
    const rect = canvas.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width,
      y = (e.clientY - rect.top) / rect.height
    const layer = layers[mode === 'one' || (mode === 'split' && x < fraction) ? active : 0]
    const ray = new T.Raycaster()
    ray.setFromCamera(new T.Vector2(x * 2 - 1, 1 - y * 2), camera)
    const targets = mode === 'combined' ? [...layers[0].meshes, ...layers[active].meshes] : layer.meshes
    const hit = ray.intersectObjects(targets, false)[0]
    select(hit?.object.userData.label ?? '')
  }
  // A short in-scene caption works without an XR DOM overlay.
  function caption() {
    const surface = document.createElement('canvas')
    surface.width = 1024
    surface.height = 96
    const ctx = surface.getContext('2d')!
    const texture = new T.CanvasTexture(surface)
    texture.colorSpace = T.SRGBColorSpace
    const geometry = new T.PlaneGeometry(0.88, 0.0825)
    const material = new T.MeshBasicMaterial({
      map: texture,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    })
    const mesh = new T.Mesh(geometry, material)
    mesh.renderOrder = 100
    scene.add(mesh)
    let prior = ''
    return {
      update(text: string, viewer: XRViewerPose | null) {
        mesh.visible = !!viewer
        if (!viewer) return
        if (prior !== text) {
          ctx.fillStyle = '#092427'
          ctx.fillRect(0, 0, 1024, 96)
          ctx.font = '600 36px system-ui'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillStyle = '#b8ecdc'
          ctx.fillText(text, 512, 48, 986)
          prior = text
          texture.needsUpdate = true
        }
        const { position: a, orientation: q } = viewer.transform
        mesh.quaternion.set(q.x, q.y, q.z, q.w)
        mesh.position
          .set(0, 0.264, -1.1)
          .applyQuaternion(mesh.quaternion)
          .add(new T.Vector3(a.x, a.y, a.z))
      },
      dispose() {
        scene.remove(mesh)
        geometry.dispose()
        texture.dispose()
        material.dispose()
      },
    }
  }
  let endPin: (() => void) | undefined
  let starting = false
  async function enter(pin?: PinController, ended?: () => void) {
    if (vr || starting || closed || !navigator.xr) return
    starting = true
    try {
      const session = pin
        ? await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['anchors'] })
        : await navigator.xr.requestSession('immersive-vr')
      if (closed) {
        await session.end()
        return
      }
      if (pin && session.environmentBlendMode === 'opaque') {
        await session.end()
        throw new Error('AR placement needs passthrough.')
      }
      vr = session
      const oldMode = mode
      const original = stage.position.clone()
      const orientation = stage.quaternion.clone()
      const up = new T.Vector3().fromArray(reference.proposal.view?.up ?? [0, 1, 0])
      stage.quaternion.setFromUnitVectors(up, new T.Vector3(0, 1, 0))
      stage.position.applyQuaternion(stage.quaternion)
      if (!pin) stage.position.add(new T.Vector3(0, -0.2, -1.4))
      let hud: ReturnType<typeof caption> | undefined
      if (pin) {
        holder.scale.setScalar(0.6)
        holder.visible = false
        endPin = () => {
          pin.dispose()
          hud?.dispose()
          holder.visible = true
          holder.position.set(0, 0, 0)
          holder.quaternion.identity()
          holder.scale.setScalar(1)
          endPin = undefined
          if (!closed) ended?.()
        }
      }
      const display = (m: Mode) => {
        show(m === 'two' ? 0 : active)
        mode = m
        refresh()
        change(m)
      }
      display(oldMode === 'two' ? 'two' : 'one')
      session.addEventListener('select', () => {
        if (vr === session && (!pin || pin.select())) display(mode === 'one' ? 'two' : 'one')
      })
      controls.enabled = false
      const restore = () => {
        if (closed || vr !== session) return
        vr = null
        renderer.setAnimationLoop(null)
        renderer.xr.enabled = false
        endPin?.()
        stage.position.copy(original)
        stage.quaternion.copy(orientation)
        controls.enabled = true
        mode = oldMode
        refresh()
        change(mode)
        layout()
      }
      session.addEventListener('end', () => queueMicrotask(restore), { once: true })
      try {
        renderer.xr.enabled = true
        renderer.xr.setReferenceSpaceType('local')
        const eyes = new T.PerspectiveCamera(60, 1, 0.01, 30)
        await renderer.xr.setSession(session)
        if (closed || session !== vr) return
        if (pin) {
          hud = caption()
          pin.start(session)
        }
        renderer.setAnimationLoop((t, frame) => {
          if (pin) {
            holder.visible = false
            const space = renderer.xr.getReferenceSpace()
            if (space && frame) {
              const pose = pin.frame(frame, space, t)
              if (pose) {
                const { position: a, rotation: q } = pose
                holder.position.set(a.x, a.y, a.z)
                holder.quaternion.set(q.x, q.y, q.z, q.w)
                holder.visible = true
              }
              hud?.update(
                (mode === 'two' ? 'B' : 'A') + ' · ' + pin.caption(),
                frame.getViewerPose(space) ?? null,
              )
            }
          }
          renderer.render(scene, eyes)
        })
      } catch (err) {
        await session.end().catch(() => {})
        restore()
        throw err
      }
    } finally {
      starting = false
    }
  }
  const observer = new ResizeObserver(layout)
  observer.observe(host)
  host.replaceChildren(canvas)
  layout()
  return {
    reset,
    enter,
    style(next: Appearance) { style = next; refresh() },
    setMode(next: Mode) {
      if (!vr) {
        mode = next
        refresh()
        draw()
      }
    },
    slide(value: number) {
      stream.interact()
      fraction = Math.max(0, Math.min(1, value))
      draw()
    },
    section(index: number) {
      if (!vr) {
        active = index + 1
        refresh()
        fraction = 0.5
        reset('auto')
      }
    },
    highlight(label: string) {
      layers.forEach((layer) => layer.highlight(label))
      draw()
    },
    dispose() {
      if (closed) return
      closed = true
      stream.dispose()
      observer.disconnect()
      controls.dispose()
      renderer.setAnimationLoop(null)
      endPin?.()
      void vr?.end().catch(() => {})
      vr = null
      layers.forEach((layer) => layer.dispose())
      renderer.dispose()
      canvas.remove()
    },
  }
}
