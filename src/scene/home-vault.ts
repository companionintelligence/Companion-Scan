import type { CaptureRecord } from './store.ts'

// Only routing fields stay public. The version, owner scope, row and run are
// authenticated, so a photo cannot be moved between sessions or capture slots.
type Slot = Pick<CaptureRecord, 'sessionId' | 'captureId' | 'captureIndex' | 'arRunId'>

export type SealedHome = Slot & {
  homeSeal: {
    version: 1
    key: CryptoKey
    iv: Uint8Array<ArrayBuffer>
    ciphertext: ArrayBuffer
  }
}

function context(row: Slot) {
  return new TextEncoder().encode(
    JSON.stringify([
      'companion-scan/device-local/home',
      1,
      row.sessionId,
      row.captureId,
      row.captureIndex,
      row.arRunId,
    ]),
  )
}

/**
 * One nonexportable WebCrypto key per local walk. IndexedDB clones the key
 * along with each envelope in one put, so loss of a separate key record
 * cannot strand an entire walk. Same-origin scripts with database access
 * can use the key. This is not an account vault or a screen lock.
 */
export class HomeVault {
  private keys = new Map<string, Promise<CryptoKey>>()

  forget(sessionId: string) {
    this.keys.delete(sessionId)
  }

  async seal(record: CaptureRecord): Promise<SealedHome> {
    const { sessionId, captureId, captureIndex, arRunId, blob, ...fields } = record
    const slot = { sessionId, captureId, captureIndex, arRunId }
    const json = new TextEncoder().encode(JSON.stringify({ fields, mime: blob?.type }))
    let pending = this.keys.get(sessionId)
    if (!pending) {
      pending = crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      this.keys.set(sessionId, pending)
      void pending.catch(() => {
        if (this.keys.get(sessionId) === pending) this.keys.delete(sessionId)
      })
    }
    const key = await pending
    const payload = new Uint8Array(4 + json.length + (blob?.size ?? 0))
    new DataView(payload.buffer).setUint32(0, json.length)
    payload.set(json, 4)
    if (blob) payload.set(new Uint8Array(await blob.arrayBuffer()), 4 + json.length)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: context(slot) },
      key,
      payload,
    )
    return { ...slot, homeSeal: { version: 1, key, iv, ciphertext } }
  }

  async open(row: SealedHome): Promise<CaptureRecord> {
    const { sessionId, captureId, captureIndex, arRunId, homeSeal } = row
    const { version, iv, key, ciphertext } = homeSeal
    if (
      version !== 1 ||
      key.extractable !== false ||
      key.algorithm.name !== 'AES-GCM' ||
      !(iv instanceof Uint8Array) ||
      iv.length !== 12 ||
      !(ciphertext instanceof ArrayBuffer)
    ) {
      throw new Error('Unsupported home checkpoint')
    }
    const payload = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: context(row) },
      key,
      ciphertext,
    )
    const size = new DataView(payload).getUint32(0)
    const { fields, mime } = JSON.parse(new TextDecoder().decode(new Uint8Array(payload, 4, size)))
    const photo = new Uint8Array(payload, 4 + size)
    if (
      fields.frameDropped ? photo.length !== 0 : photo.length !== fields.byteSize || typeof mime !== 'string'
    ) {
      throw new Error('Invalid home checkpoint')
    }
    const blob = fields.frameDropped ? null : new Blob([photo], { type: mime })
    if (!this.keys.has(sessionId)) this.keys.set(sessionId, Promise.resolve(key))
    return { ...fields, captureId, sessionId, captureIndex, arRunId, blob }
  }
}
