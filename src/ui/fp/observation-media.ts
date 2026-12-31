import type { ObservationMark } from '../../shared/field-observation.ts'
import { isMacDesktopShell } from '../../shared/api-base.ts'
import { h } from './dom.ts'

const MB = 1024 * 1024
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm']
export const AUDIO_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/aac']

export function asData(file: Blob, kind: 'video' | 'audio'): Promise<string> {
  // Browsers call an .m4a file audio/x-m4a. The server takes it as audio/mp4.
  const type = file.type.split(';')[0].toLowerCase().replace('audio/x-m4a', 'audio/mp4')
  if (!(kind === 'video' ? VIDEO_TYPES : AUDIO_TYPES).includes(type)) throw Error('Choose a supported recording.')
  const max = kind === 'video' ? 12 : 2
  if (!file.size || file.size > max * MB) throw Error(`Choose a recording up to ${max} MB.`)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('Could not read that recording.'))
    reader.readAsDataURL(file.slice(0, file.size, type))
  })
}

/** Keep a separate clean, upright copy with no camera EXIF. */
export async function cameraPhoto(doc: Document, file: File): Promise<string> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type) || !file.size || file.size > 32 * MB)
    throw Error('Choose a photo up to 32 MB.')
  const img = doc.createElement('img')
  const url = URL.createObjectURL(file)
  try {
    img.src = url
    await img.decode()
    const ratio = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = doc.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('No canvas.')
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const photo = canvas.toDataURL('image/jpeg', 0.9)
    if (!photo.startsWith('data:image/jpeg;base64,')) throw Error('No JPEG.')
    return photo
  } catch { throw Error('Could not open this photo. Check that it’s on the device or try a JPEG.') }
  finally { URL.revokeObjectURL(url) }
}

export function pointInImage(rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, clientX: number, clientY: number) {
  const unit = (p: number) => Math.max(0, Math.min(1, p))
  return { x: unit((clientX - rect.left) / Math.max(1, rect.width)), y: unit((clientY - rect.top) / Math.max(1, rect.height)) }
}

function paint(ctx: CanvasRenderingContext2D, mark: ObservationMark) {
  const { width, height } = ctx.canvas
  const x = width * mark.x, y = height * mark.y, x2 = width * mark.x2, y2 = height * mark.y2
  const size = Math.max(width, height) / 100
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  if (mark.kind === 'circle') ctx.arc(x, y, Math.hypot(x2 - x, y2 - y), 0, Math.PI * 2)
  else {
    const angle = Math.atan2(y2 - y, x2 - x)
    ctx.moveTo(x, y)
    ctx.lineTo(x2, y2)
    for (const turn of [-0.52, 0.52]) {
      ctx.moveTo(x2, y2)
      ctx.lineTo(x2 - size * 4 * Math.cos(angle + turn), y2 - size * 4 * Math.sin(angle + turn))
    }
  }
  ctx.lineWidth = size * 1.45
  ctx.strokeStyle = '#08212a'
  ctx.stroke()
  ctx.lineWidth = size * 0.8
  ctx.strokeStyle = '#7af2d4'
  ctx.stroke()
}

/** Keep coordinates on the photo, not in screen pixels. A cancelled drag never writes an annotation. */
export function markup(doc: Document, src: string, initial: ObservationMark[], change: (marks: ObservationMark[]) => void): HTMLElement {
  const marks = [...initial]
  const canvas = h(doc, 'canvas', 'obs-photo', { 'aria-label': 'Photo. Drag to mark a detail or describe it in the note.' })
  const ctx = canvas.getContext('2d')!
  const img = doc.createElement('img')
  let kind: ObservationMark['kind'] = 'circle'
  let pending: ObservationMark | undefined
  let pointer: number | null = null
  const tools = h(doc, 'div', 'obs-tools', { role: 'group', 'aria-label': 'Mark up photo' })
  const undo = h(doc, 'button', '', { type: 'button' }, ['Undo mark'])
  const hint = h(doc, 'p', 'fp-field-help')
  function draw() {
    if (img.naturalWidth) {
      ctx.drawImage(img, 0, 0)
      for (const mark of marks) paint(ctx, mark)
      if (pending) paint(ctx, pending)
    }
    undo.disabled = !marks.length
    hint.textContent = marks.length >= 50 ? '50 marks saved. Undo one before adding another.' :
      kind === 'circle' ? 'Drag from the center of a detail to circle it.' : 'Drag toward a detail to point at it.'
  }
  const options = (['circle', 'arrow'] as const).map(shape => {
    const button = h(doc, 'button', '', { type: 'button', 'aria-pressed': String(kind === shape) }, [shape === 'circle' ? 'Circle' : 'Arrow'])
    button.onclick = () => {
      kind = shape
      for (const option of options) option.setAttribute('aria-pressed', String(option === button))
      draw()
    }
    return button
  })
  tools.append(...options, undo)
  undo.onclick = () => { marks.pop(); change([...marks]); draw() }
  img.onload = () => { canvas.width = img.naturalWidth; canvas.height = img.naturalHeight; draw() }
  img.onerror = () => { hint.textContent = 'Cannot show the photo on this device.' }
  img.src = src
  const point = (e: PointerEvent) => pointInImage(canvas.getBoundingClientRect(), e.clientX, e.clientY)
  canvas.onpointerdown = e => {
    if (e.button !== 0 || pointer !== null || !img.naturalWidth || marks.length >= 50) return
    pointer = e.pointerId
    canvas.setPointerCapture(pointer)
    const { x, y } = point(e)
    pending = { x, y, x2: x, y2: y, kind }
  }
  canvas.onpointermove = e => {
    if (pointer !== e.pointerId || !pending) return
    const { x, y } = point(e)
    pending.x2 = x
    pending.y2 = y
    draw()
  }
  canvas.onpointerup = e => {
    if (pointer !== e.pointerId || !pending) return
    const { x, y } = point(e)
    if (Math.hypot(x - pending.x, y - pending.y) > 0.008) {
      marks.push({ ...pending, x2: x, y2: y })
      change([...marks])
    }
    pending = undefined
    pointer = null
    draw()
  }
  canvas.onlostpointercapture = e => {
    if (pointer === e.pointerId) { pointer = null; pending = undefined; draw() }
  }
  draw()
  return h(doc, 'div', 'obs-markup', {}, [canvas, tools, hint])
}

/**
 * Whether Voice can record here. Never in the Mac app: its Info.plist has no text for the microphone, and macOS can end an
 * app that asks without one. WebKit offers the page the microphone all the same, because the app has a camera text.
 */
export function canRecordVoice(): boolean {
  return !isMacDesktopShell() && !!navigator.mediaDevices?.getUserMedia && 'MediaRecorder' in globalThis
}

/** Only a user action starts the mic. Tracks are closed on timeout, Back, sign-out and page hide. */
export async function recordVoice(mayStart: () => boolean, done: (blob: Blob) => void, fail: () => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
  const release = () => stream.getTracks().forEach(t => t.stop())
  try {
    if (!mayStart()) throw Error('Capture closed.')
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64_000 })
    const parts: Blob[] = []
    let timer = 0
    let failed = false
    const stop = () => {
      window.clearTimeout(timer)
      if (recorder.state !== 'inactive') recorder.stop()
      release()
    }
    recorder.ondataavailable = e => { if (e.data.size) parts.push(e.data) }
    recorder.onerror = () => { failed = true; stop(); fail() }
    recorder.onstop = () => {
      release()
      window.clearTimeout(timer)
      if (!failed) done(new Blob(parts, { type: parts[0]?.type || recorder.mimeType }))
    }
    recorder.start()
    timer = window.setTimeout(stop, 45_000)
    return stop
  } catch (error) { release(); throw error }
}
