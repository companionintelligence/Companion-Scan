import type { FieldObservation, ObservationMark, ObservationTask } from '../../src/shared/field-observation.ts'

const MiB = 1024 * 1024
// 12 MiB of media + 2 MiB of sound, after base64, plus markup and text.
export const OBSERVATION_BYTES = 19 * MiB
export const validObservationId = (id: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown, limit: number, empty = false): value is string {
  return typeof value === 'string' && value.length <= limit && (empty || !!value.trim()) && !value.includes('\0')
}

function task(value: unknown): value is ObservationTask {
  return record(value) && Object.keys(value).length === 3 && typeof value.id === 'string' &&
    /^[\w-]{1,64}$/.test(value.id) && text(value.text, 180) &&
    (value.review === 'needed' || value.review === 'attached' || value.review === 'verified')
}

function mark(value: unknown): value is ObservationMark {
  return record(value) && Object.keys(value).length === 5 && (value.kind === 'circle' || value.kind === 'arrow') &&
    [value.x, value.y, value.x2, value.y2].every(v => typeof v === 'number' && v >= 0 && v <= 1)
}

// Public previews are always decoded and re-encoded, never a client-supplied data URL.
// Private audio/video archives retain their original codec parameters.
function media(value: unknown, audio: boolean): value is string {
  if (typeof value !== 'string' || value.length > OBSERVATION_BYTES) return false
  const comma = value.indexOf(',')
  if (comma < 0 || comma > 128) return false
  const header = value.slice(0, comma)
  if (audio ? !/^data:audio\/(?:webm|wav|mp4|mpeg|ogg|aac)(?:;codecs=[\w.\-]+)?;base64$/.test(header)
    : !/^data:(?:image\/jpeg|video\/(?:webm|mp4|quicktime)(?:;codecs=[\w.\-]+)?);base64$/.test(header)) return false
  const encoded = value.slice(comma + 1)
  if (!encoded || encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded)) return false
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length > (audio ? 2 : 12) * MiB || bytes.toString('base64') !== encoded) return false
  return !header.startsWith('data:image/') || (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
}

const FIELDS = new Set(['id', 'title', 'updatedAt', 'capturedAt', 'project', 'room', 'note', 'media', 'marks', 'audio', 'checklist'])

export function validObservation(value: unknown): value is FieldObservation {
  if (!record(value) || Object.keys(value).some(k => !FIELDS.has(k))) return false
  if (typeof value.id !== 'string' || !validObservationId(value.id) || !text(value.title, 180)) return false
  if (typeof value.capturedAt !== 'number' || !Number.isSafeInteger(value.capturedAt) || value.capturedAt < 0 ||
      typeof value.updatedAt !== 'number' || !Number.isSafeInteger(value.updatedAt) || value.updatedAt < value.capturedAt || value.updatedAt > 8.64e15) return false
  if (value.project !== undefined && !text(value.project, 180)) return false
  if (value.room !== undefined && !text(value.room, 180)) return false
  if (value.note !== undefined && !text(value.note, 4000, true)) return false
  if (value.audio !== undefined && !media(value.audio, true)) return false
  if (value.media !== undefined && !media(value.media, false)) return false
  if (value.marks !== undefined && (!Array.isArray(value.marks) || value.marks.length > 50 ||
      !value.marks.every(mark) || (value.marks.length && !value.media?.startsWith('data:image/jpeg;')))) return false
  return Array.isArray(value.checklist) && value.checklist.length <= 64 && value.checklist.every(task) &&
    new Set(value.checklist.map(t => t.id)).size === value.checklist.length &&
    (!!value.media || value.checklist.every(t => t.review === 'needed'))
}

export interface ObservationPreview {
  title: string
  note?: string
  photo?: string
}

/** Bake the overlay into the recipient copy so hiding a layer cannot recover
 * source pixels. Marks are illustrations, not a redaction tool. */
function overlay(marks: ObservationMark[], width: number, height: number): Buffer {
  const stroke = Math.max(width, height) / 100
  const shapes = marks.map(m => {
    const x = m.x * width, y = m.y * height
    const x2 = m.x2 * width, y2 = m.y2 * height
    const length = Math.hypot(x2 - x, y2 - y)
    if (m.kind === 'circle') return `<circle cx="${x}" cy="${y}" r="${length}"/>`
    const angle = Math.atan2(y2 - y, x2 - x)
    const tip = stroke * 4
    const end = (delta: number) => `${x2 - tip * Math.cos(angle + delta)},${y2 - tip * Math.sin(angle + delta)}`
    return `<path d="M${x},${y} L${x2},${y2} M${end(-0.52)} L${x2},${y2} L${end(0.52)}"/>`
  }).join('')
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="#08212a" stroke-width="${stroke * 1.45}">${shapes}</g><g stroke="#7af2d4" stroke-width="${stroke * 0.8}">${shapes}</g></svg>`)
}

export async function previewOf(observation: FieldObservation): Promise<ObservationPreview> {
  const result: ObservationPreview = { title: observation.title }
  if (observation.note) result.note = observation.note
  if (observation.media?.startsWith('data:image/jpeg;')) {
    const { default: sharp } = await import('sharp')
    const input = Buffer.from(observation.media.slice('data:image/jpeg;base64,'.length), 'base64')
    const decoded = sharp(input, { limitInputPixels: 24_000_000, failOn: 'warning' })
    if ((await decoded.metadata()).format !== 'jpeg') throw new Error('Invalid photograph')
    const { data, info } = await decoded.rotate().resize(1920, 1920, { fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const image = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
    if (observation.marks?.length) image.composite([{ input: overlay(observation.marks, info.width, info.height) }])
    result.photo = 'data:image/jpeg;base64,' + (await image.jpeg({ quality: 88 }).toBuffer()).toString('base64')
  }
  return result
}
