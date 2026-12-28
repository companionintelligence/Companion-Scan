/**
 * readBytes (server/fs_util.ts) reads a file over 2 GiB. `fs.readFile` refuses one (`ERR_FS_FILE_TOO_LARGE`), so a scan
 * the upload stored under a raised UPLOAD_MAX_SCAN_BYTES could not be optimized, sent to Memory or downloaded: each of
 * those reads the scan whole.
 *
 *   node --test tests/unit/server/fs_util_read.test.ts
 */
import { assert, assertEquals, assertRejects } from './assert.ts'
import { makeTempDir, readAll, readBytes } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { freemem } from 'node:os'
import { test } from 'node:test'

const GIB = 1024 ** 3

test('a file over 2 GiB is read in pieces a single read accepts', async () => {
  // FileHandle#read throws ERR_OUT_OF_RANGE for more than 2147483647 bytes at once. A stand-in for a 2,306,867,200-byte
  // scan: readAll only reads its length and hands it on, so no 2 GiB array is needed.
  const size = 2_306_867_200
  const bytes = { byteLength: size } as unknown as Uint8Array
  const asked: Array<[number, number]> = []
  const strict = {
    read(_into: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }> {
      if (length > 2_147_483_647) return Promise.reject(new RangeError(`Received ${length}`))
      assertEquals(position, offset, 'each piece lands where it was read from')
      asked.push([offset, length])
      return Promise.resolve({ bytesRead: length })
    },
  }
  assertEquals(await readAll(strict, bytes), size, 'every byte is read')
  assertEquals(asked.reduce((sum, [, length]) => sum + length, 0), size)
  assert(asked.length > 1, 'in more than one read')
})

test('a read that gives fewer bytes than asked is asked again until the file ends', async () => {
  const file = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])
  const slow = {
    read(into: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }> {
      const piece = file.subarray(position, Math.min(file.byteLength, position + Math.min(length, 3)))
      into.set(piece, offset)
      return Promise.resolve({ bytesRead: piece.byteLength })
    },
  }
  const whole = new Uint8Array(8)
  assertEquals(await readAll(slow, whole), 8)
  assertEquals([...whole], [...file])
  // The file shrank after its size was read: what is there is read. The count says how much.
  const longer = new Uint8Array(12)
  assertEquals(await readAll(slow, longer), 8)
  assertEquals([...longer.subarray(0, 8)], [...file])
})

test('a read is given up once its signal aborts', async () => {
  const stop = new AbortController()
  const reads: number[] = []
  const handle = {
    read(_into: Uint8Array, offset: number, length: number): Promise<{ bytesRead: number }> {
      reads.push(offset)
      stop.abort()
      return Promise.resolve({ bytesRead: Math.min(length, 4) })
    },
  }
  await assertRejects(() => readAll(handle, new Uint8Array(12), stop.signal))
  assertEquals(reads, [0], 'no read after the abort')
})

test('readBytes reads a real file over 2 GiB, which fs.readFile refuses', { skip: freemem() < 4 * GIB && 'needs 4 GiB of free memory' }, async () => {
  const dir = await makeTempDir({ prefix: 'fs-util-read-' })
  const path = `${dir}/big.glb`
  try {
    // A sparse file: 2 GiB and 8 bytes on paper, two bytes on disk.
    const size = 2 * GIB + 8
    const handle = await fs.open(path, 'w')
    try {
      await handle.write(Uint8Array.of(0x67), 0, 1, 0)
      await handle.write(Uint8Array.of(0x46), 0, 1, size - 1)
    } finally {
      await handle.close()
    }
    await assertRejects(() => fs.readFile(path), RangeError, 'greater than 2 GiB')
    const bytes = await readBytes(path)
    assertEquals(bytes.byteLength, size)
    assertEquals(bytes[0], 0x67, 'the first byte')
    assertEquals(bytes[size - 1], 0x46, 'the last byte')
    assertEquals(Object.getPrototypeOf(bytes), Uint8Array.prototype, 'a plain Uint8Array, as for a small file')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('readBytes still reads a small file whole and says when a file is not there', async () => {
  const dir = await makeTempDir({ prefix: 'fs-util-read-' })
  try {
    await fs.writeFile(`${dir}/small.bin`, Uint8Array.from([1, 2, 3]))
    const bytes = await readBytes(`${dir}/small.bin`)
    assertEquals([...bytes], [1, 2, 3])
    assertEquals(Object.getPrototypeOf(bytes), Uint8Array.prototype)
    assertEquals(bytes.buffer.byteLength, 3, 'the array holds exactly the file')
    const missing = await readBytes(`${dir}/missing.bin`).catch((error: unknown) => error)
    assertEquals((missing as { code?: string }).code, 'ENOENT')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
