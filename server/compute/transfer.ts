/** Private worker protocol. Only a fixed set of relative basenames ever crosses the wire.
 * One length-prefixed JSON header then the exact file bytes in order, streamed both ways.
 * TLS authenticates the entire exchange. No archive extraction or user-supplied command. */
import * as fs from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { addAbortSignal, type Writable, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export type Stage = 'colmap' | 'brush' | 'masks'
type Direction = 'inputs' | 'outputs'
export interface Source { name: string; path: string }
interface Item { name: string; size: number }
export interface Packet {
  version: 1
  stage: Stage
  options: Record<string, unknown>
  files: Item[]
}

const MAX_HEADER = 512 * 1024
const MAX_BYTES = 6 * 1024 ** 3
const MAX_GEOMETRY = 1536 * 1024 ** 2
const KFRAME = /^kf-[0-9]{1,8}\.jpg$/
export function validName(name: string, stage: Stage, direction: Direction) {
  if (stage === 'masks') return direction === 'inputs' ? KFRAME.test(name) : name === 'masks.json'
  if (direction === 'outputs') return stage === 'colmap'
    ? ['images.bin', 'cameras.bin', 'points3D.bin'].includes(name)
    : /^splat_[0-9]{1,7}\.ply$/.test(name)
  if (stage === 'colmap') return KFRAME.test(name) || name === 'keyframes.jsonl'
  return name === 'transforms.json' || name === 'sparse_pc.ply' ||
    (name.startsWith('images/') && KFRAME.test(name.slice(7)))
}

function validate(packet: Packet, stage: Stage, direction: Direction) {
  if (packet?.version !== 1 || packet.stage !== stage || !Array.isArray(packet.files) ||
      packet.files.length > 2002 || !packet.options || typeof packet.options !== 'object') throw Error('Bad packet')
  if (stage === 'masks' && packet.files.length > 16) throw Error('Too many mask frames')
  let sum = 0
  const names = new Set<string>()
  for (const file of packet.files) {
    const { name, size } = file
    if (typeof name !== 'string' || !validName(name, stage, direction) || names.has(name)) throw Error('Unexpected file')
    const cap = name === 'masks.json' ? 32 * 1024 ** 2 : name.endsWith('.jpg') ? 12_000_000 : name.includes('.json') ? 16_000_000 : MAX_GEOMETRY
    if (!Number.isSafeInteger(size) || size < 1 || size > cap || (sum += size) > MAX_BYTES) throw Error('Invalid size')
    names.add(name)
  }
  if (direction === 'inputs') {
    if (stage === 'brush' && !names.has('transforms.json')) throw Error('Missing transforms')
    if (![...names].some((name) => name.endsWith('.jpg'))) throw Error('No frames')
  } else if (names.size !== (stage === 'colmap' ? 3 : 1)) throw Error('Missing result')
}

/** Files are ordinary files only. A dataset link must be resolved and checked by the caller. */
export async function preparePacket(stage: Stage, direction: Direction, options: Packet['options'], sources: Source[],
  signal?: AbortSignal) {
  signal?.throwIfAborted()
  const files: Item[] = []
  for (const { path, name } of sources) {
    const stat = await fs.lstat(path)
    signal?.throwIfAborted()
    if (!stat.isFile()) throw Error('Expected a file')
    files.push({ name, size: stat.size })
  }
  const packet: Packet = { version: 1, stage, options, files }
  validate(packet, stage, direction)
  const header = Buffer.from(JSON.stringify(packet))
  if (header.length > MAX_HEADER) throw Error('Header too large')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(header.length)
  async function* bytes() {
    yield length
    yield header
    for (const [i, { path }] of sources.entries()) {
      const f = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      try {
        const stat = await f.stat()
        if (!stat.isFile() || stat.size !== files[i].size) throw Error('Input changed')
        yield* f.createReadStream({ autoClose: false, end: stat.size - 1 })
      } finally { await f.close() }
    }
  }
  return {
    length: 4 + header.length + files.reduce((s, f) => s + f.size, 0),
    send: (out: Writable, signal: AbortSignal) => pipeline(bytes(), out, { signal }),
  }
}

/** Always unpack into a fresh private temporary directory. The caller discards it on any error. */
export async function receivePacket(input: Readable, root: string, stage: Stage, direction: Direction, signal: AbortSignal) {
  signal.throwIfAborted()
  const it = addAbortSignal(signal, input)[Symbol.asyncIterator]()
  let pending = Buffer.alloc(0) as Buffer
  async function take(max: number) {
    signal.throwIfAborted()
    while (!pending.length) {
      const { done, value } = await it.next()
      if (done || !Buffer.isBuffer(value)) throw Error('Short transfer')
      pending = value
    }
    const out = pending.subarray(0, max)
    pending = pending.subarray(out.length)
    return out
  }
  async function read(n: number) {
    if (n < 1 || n > MAX_HEADER) throw Error('Invalid header size')
    const result = Buffer.alloc(n)
    for (let at = 0; at < n;) at += (await take(n - at)).copy(result, at)
    return result
  }
  const packet: Packet = JSON.parse((await read((await read(4)).readUInt32BE())).toString())
  validate(packet, stage, direction)
  if (stage === 'brush' && direction === 'inputs') await fs.mkdir(join(root, 'images'), { mode: 0o700 })
  for (const { name, size } of packet.files) {
    const handle = await fs.open(join(root, name), 'wx', 0o600)
    try {
      for (let left = size; left > 0;) {
        const chunk = await take(left)
        await handle.writeFile(chunk)
        left -= chunk.length
      }
    } finally { await handle.close() }
  }
  if (pending.length || !(await it.next()).done) throw Error('Unexpected trailing data')
  signal.throwIfAborted()
  return packet
}
