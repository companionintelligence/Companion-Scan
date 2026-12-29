/** Session-local Scan guides. Bodies, clothes, motions and face shapes share one self-contained GLB.
 * Adapted from Companion Avatar. See LICENSE for terms and the required LifeScope notice. */
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { hideDepthLayer } from './layer-rows.ts'
import type { GuideAudio } from '../agents/guide-voice.ts'

const styles = {
  oscar: { tempo: 0.84, phase: 0.71, tilt: -0.038, smile: 0.32 },
  june: { tempo: 0.94, phase: 1.56, tilt: 0.05, smile: 0.39 },
  iris: { tempo: 0.89, phase: 4.6, tilt: -0.06, smile: 0.43 },
}

export type GuideName = keyof typeof styles
export interface GuideActor {
  /** Face toward +Z, foot plane at y=0, one scene unit per metre. */
  root: THREE.Object3D
  update(timeMs: number, dtSeconds: number, state: { listening: boolean; thinking: boolean; audio?: GuideAudio }): void
  dispose(): void
}

// Indexes correspond to the original Rocketbox AA_VI_00…14 shapes. A device
// voice gives word starts, local synthesis gives the playback clock and PCM
// level. Both need an approximation of the sounds inside each English word.
const sounds: Record<string, number> = {
  p: 1, b: 1, m: 1, f: 2, v: 2, ph: 2, th: 3, t: 4, d: 4,
  k: 5, c: 5, g: 5, q: 5, ch: 6, sh: 6, j: 6, s: 7, z: 7, x: 7,
  n: 8, l: 8, ng: 8, r: 9, a: 10, e: 11, ee: 11, i: 12, y: 12, o: 13, u: 14, oo: 14, w: 14,
}
const digits = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
type Word = { start: number; end: number; offset: number; next: number; shapes: number[] }

export class GuideMouth {
  private words: Word[] = []
  private previous?: GuideAudio
  private anchor = 0
  private offset = 0
  private rate = 1
  private last = -1
  readonly levels = new Float32Array(15)

  private begin(audio: GuideAudio, now: number) {
    this.words = []
    this.anchor = now
    this.offset = 0
    this.last = -1
    let start = 0
    for (const token of audio.speech.matchAll(/\S+/gu)) {
      const normalized = token[0].toLowerCase().replace(/\d/g, d => digits[Number(d)])
      const shapes = (normalized.match(/ph|th|ch|sh|ng|ee|oo|[a-z]/g) ?? [])
        .map(sound => sounds[sound]).filter(Boolean)
      if (!shapes.length) continue
      const end = start + Math.min(920, 115 + shapes.length * 52)
      this.words.push({ start, end, offset: token.index, next: token.index + token[0].length, shapes })
      start = end + (/[.?!]$/.test(token[0]) ? 250 : /[,;:]$/.test(token[0]) ? 120 : 26)
    }
    const length = this.words.at(-1)?.end
    this.rate = length && audio.duration && audio.duration > 0
      ? length / (audio.duration * 1000)
      : THREE.MathUtils.clamp(audio.rate || 1, 0.4, 3)
  }

  sample(audio: GuideAudio | undefined, now: number, guide: GuideName) {
    this.levels.fill(0)
    if (!audio) {
      this.previous = undefined
      this.words = []
      return this.levels
    }
    if (audio.speech !== this.previous?.speech || audio.position !== this.previous?.position) this.begin(audio, now)
    this.previous = audio
    const at = audio.word
    if (at !== undefined && !audio.position && at > this.last) {
      const word = this.words.find(w => w.offset <= at && at < w.next)
      if (word && word.offset > this.last) {
        this.last = word.offset
        this.anchor = now
        this.offset = word.start
      }
    }
    const energy = audio.energy?.()
    if (energy !== undefined && (!Number.isFinite(energy) || energy <= 0.01)) return this.levels
    const ms = audio.position ? audio.position() * 1000 : now - this.anchor
    if (!Number.isFinite(ms)) return this.levels
    const time = this.offset + Math.max(0, ms) * this.rate
    const word = this.words.find(w => time >= w.start && time < w.end)
    if (!word) {
      if (energy !== undefined) this.levels[10] = Math.min(0.35, energy)
      else if (time > (this.words.at(-1)?.end ?? 0) + 200) this.levels[10] = 0.28 * Math.sin(time * 0.012) ** 2
      return this.levels
    }
    const n = word.shapes.length
    const phase = ((time - word.start) / (word.end - word.start)) * n
    const i = Math.floor(phase)
    const current = word.shapes[i]
    const next = word.shapes[i + 1] ?? 0
    // Short overlaps soften abrupt transitions. Do not pull the lips open
    // for a neighbouring vowel during a full p/b/m closure.
    const blend = THREE.MathUtils.smoothstep(phase - i, 0.55, 1)
    const strength = energy === undefined ? 1 : Math.min(1, Math.sqrt(energy * 2))
    const apply = (id: number, weight: number) => {
      if (!id) return
      const emphasis = (guide === 'oscar' && id >= 13) || (guide === 'iris' && (id === 11 || id === 12))
      this.levels[id] += weight * (id === 1 ? 1 : strength * (emphasis ? 0.72 : 0.59))
    }
    apply(current, 1 - blend)
    apply(next, blend)
    return this.levels
  }
}

function release(root: THREE.Object3D) {
  const textures = new Set<THREE.Texture>()
  root.removeFromParent()
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return
    if (node instanceof THREE.SkinnedMesh) node.skeleton.dispose()
    node.geometry.dispose()
    for (const material of [node.material].flat()) {
      for (const item of Object.values(material)) if (item instanceof THREE.Texture) textures.add(item)
      material.dispose()
    }
  })
  for (const texture of textures) {
    texture.dispose()
    const bitmap = texture.source.data as Partial<ImageBitmap> | undefined
    bitmap?.close?.()
  }
}

/** The body clips omit the eyes and head. Aim in the guide's frame even
 * after the guide has moved between editor and headset reference spaces. */
function joint(root: THREE.Object3D, name: string) {
  const bone = root.getObjectByName('Bip01_' + name)
  const parent = bone?.parent
  if (!bone || !parent) throw new Error('Missing guide joint')
  const base = bone.quaternion.clone()
  const transform = new THREE.Quaternion()
  const rotation = new THREE.Quaternion()
  const angles = new THREE.Euler()
  return (pitch: number, yaw: number, roll: number) => {
    parent.getWorldQuaternion(transform)
    transform.premultiply(root.getWorldQuaternion(rotation).invert())
    rotation.setFromEuler(angles.set(pitch, yaw, roll)).multiply(transform)
    bone.quaternion.copy(transform.invert()).multiply(rotation).multiply(base)
  }
}

export function bindGuideActor(guide: GuideName, root: THREE.Object3D, clips: THREE.AnimationClip[]): GuideActor {
  const style = styles[guide]
  const mixer = new THREE.AnimationMixer(root)
  const action = (name: string, weight: number) => {
    const clip = THREE.AnimationClip.findByName(clips, name)
    if (!clip) throw new Error('Missing guide motion')
    return mixer.clipAction(clip).setEffectiveWeight(weight).play()
  }
  const idle = action('idle_breathe', 1)
  const talk = action('talk', 0)
  const listen = action('listen', 0)
  const head = joint(root, 'Head')
  const left = joint(root, 'LEye')
  const right = joint(root, 'REye')
  const face: Array<{ levels: number[]; index: number; target: number; speech: boolean }> = []
  root.traverse(mesh => {
    if (!(mesh instanceof THREE.Mesh)) return
    for (const mat of [mesh.material].flat()) {
      if (mat.name.includes('opacity')) {
        mat.alphaTest = 0.35
        mat.transparent = false
        mat.side = THREE.DoubleSide
      }
      mat.metalness = 0
      mat.roughness = 0.89
    }
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary ?? {})) {
      const match = /^(AA_VI|AK)_(\d+)_/.exec(name)
      if (match && mesh.morphTargetInfluences) {
        face.push({ index, levels: mesh.morphTargetInfluences, target: Number(match[2]), speech: match[1] === 'AA_VI' })
      }
    }
  })
  const mouth = new GuideMouth()
  const motion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')
  let elapsed = 0
  let speaking = 0
  let listening = 0
  let thinking = 0
  let closed = false
  const actor: GuideActor = {
    root,
    update(now, seconds, state) {
      if (closed) return
      const dt = THREE.MathUtils.clamp(seconds, 0, 0.1)
      const still = motion && motion.matches
      if (!still) elapsed += dt
      const transition = (level: number, active: boolean) => still ? 0 : THREE.MathUtils.damp(level, active ? 1 : 0, 5, dt)
      speaking = transition(speaking, !!state.audio)
      listening = transition(listening, !state.audio && state.listening)
      thinking = transition(thinking, !state.audio && state.thinking)
      talk.setEffectiveWeight(0.72 * speaking)
      listen.setEffectiveWeight(0.62 * listening)
      idle.setEffectiveWeight(1 - talk.weight - listen.weight)
      const t = elapsed * style.tempo + style.phase
      mixer.setTime(t)
      const weights = mouth.sample(state.audio, now, guide)
      const beat = speaking * Math.sin(2.61 * t) * Math.sin(0.87 * t)
      const yaw = 0.032 * Math.sin(1.57 * t) + 0.12 * thinking
      const pitch = 0.019 * Math.sin(1.86 * t) + 0.043 * beat + 0.052 * thinking + 0.032 * listening
      head(pitch, yaw, style.tilt * (Math.sin(0.92 * t) + listening))
      left(-0.8 * pitch - 0.024, -0.8 * yaw + 0.1 * thinking, 0)
      right(-0.8 * pitch - 0.024, -0.8 * yaw + 0.1 * thinking, 0)
      const blink = still ? 0 : Math.max(0, Math.cos(t * 2.13 + 0.45 * Math.sin(t * 1.8) - 2.7)) ** 85
      const smile = style.smile * (1 - 0.65 * speaking) * (1 - weights[1])
      for (const { levels, index, target, speech } of face) {
        levels[index] = speech ? weights[target] : target === 3 ? 0.095 + 0.095 * beat + 0.19 * listening
          : target <= 10 ? blink : target <= 20 ? 0.12 * (1 - blink) : smile
      }
    },
    dispose() {
      if (closed) return
      closed = true
      mouth.sample(undefined, 0, guide)
      mixer.stopAllAction()
      mixer.uncacheRoot(root)
      release(root)
    },
  }
  actor.update(0, 0, { listening: false, thinking: false })
  return actor
}

export async function createGuideActor(guide: GuideName): Promise<GuideActor> {
  if (!Object.hasOwn(styles, guide)) throw new Error('Unknown guide')
  const response = await fetch('/guides/' + guide + '.glb', { mode: 'same-origin', credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error('Guide unavailable')
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const file = await loader.parseAsync(await response.arrayBuffer(), '')
  try {
    // Guide models are bundled, never a surface for displaying depth samples.
    for (const scene of file.scenes) hideDepthLayer(scene)
    return bindGuideActor(guide, file.scene, file.animations)
  } catch (error) {
    release(file.scene)
    throw error
  }
}
