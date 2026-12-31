/**
 * A Blender working copy, never a replacement scan. Keep IDs as JSON strings:
 * Blender ID properties drop nulls, round numbers and cannot express all nested
 * evidence. Only supported geometry and inert metadata go to the subprocess.
 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Document, NodeIO, Primitive, type Node, type Accessor, type GLTF } from '@gltf-transform/core'
import { readScanGlb } from '../world_export.ts'

export const MAX_BYTES = 128 * 1024 * 1024
const MAX_VERTICES = 2_000_000
const EPS = 1e-4
const digest = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
function requireValid(value: unknown, reason: string): asserts value {
  if (!value) throw new Error('Blender exchange refused: ' + reason)
}

function inspect(bytes: Uint8Array) {
  requireValid(bytes.byteLength <= MAX_BYTES && bytes.byteLength >= 28, 'file size')
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u = (at: number) => v.getUint32(at, true)
  requireValid(u(0) === 0x46546c67 && u(4) === 2 && u(8) === bytes.length && u(16) === 0x4e4f534a, 'GLB header')
  const offset = 20 + u(12)
  requireValid(
    offset <= 16 * 1024 * 1024 &&
      offset + 8 <= bytes.length &&
      u(offset + 4) === 0x004e4942 &&
      offset + 8 + u(offset) === bytes.length,
    'embedded GLB required',
  )
  const json: GLTF.IGLTF = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, offset)))
  requireValid(
    json.buffers?.length === 1 &&
      json.buffers[0].uri === undefined &&
      json.buffers[0].byteLength <= u(offset) &&
      !json.images?.some((i) => i.uri !== undefined),
    'external resources',
  )
  requireValid(
    json.scenes?.length === 1 &&
      json.nodes?.length &&
      json.nodes.length <= 8192 &&
      !json.animations?.length &&
      !json.skins?.length &&
      !json.extensionsUsed?.some((e) => /splatting|meshopt|instancing/i.test(e)),
    'single static scene required',
  )
  // Reject malformed counts before any typed array allocation. Repeated mesh
  // references count once here and again per node when making the carrier.
  let elements = 0
  for (const a of json.accessors ?? []) {
    requireValid(Number.isSafeInteger(a.count) && a.count > 0 && a.count <= MAX_VERTICES * 6, 'accessor count')
    elements += a.count
    requireValid(elements <= MAX_VERTICES * 16, 'accessor limit')
  }
  const visited = new Set<number>()
  function visit(index: number, depth: number) {
    requireValid(Number.isSafeInteger(index) && index >= 0, 'node index')
    const node = json.nodes?.[index]
    requireValid(depth <= 128 && node && !visited.has(index), 'invalid node hierarchy')
    visited.add(index)
    for (const kid of node.children ?? []) visit(kid, depth + 1)
  }
  for (const id of json.scenes[0].nodes ?? []) visit(id, 0)
  requireValid(visited.size === json.nodes.length, 'detached node')
  return { json, bin: offset + 8 }
}

function tagDictionary(node: Node, tables: Map<Node, number>) {
  for (let n: Node | null = node; n; n = n.getParentNode()) {
    const known = tables.get(n)
    if (known !== undefined) return known
    const table = n.getExtras().pointTags as
      | { objectIds?: unknown[]; unassigned?: number; attribute?: string }
      | undefined
    if (table) {
      const ids = table.objectIds
      requireValid(
        Array.isArray(ids) &&
          ids.length > 0 &&
          ids.length <= 65536 &&
          ids.every((v) => typeof v === 'string' && v) &&
          new Set(ids).size === ids.length &&
          ids[0] === 'unassigned' &&
          table.attribute === '_SCAN_TAG' &&
          table.unassigned === 0,
        'point ID table',
      )
      // Each index belongs to one scan-local object, even in a multi-scan
      // export where another scan may have used the same object ID.
      const references = new Map<string, number>()
      n.traverse((child) => {
        const id = child.getExtras().objectId
        if (typeof id === 'string') references.set(id, (references.get(id) ?? 0) + 1)
      })
      requireValid(
        ids.slice(1).every((id) => typeof id === 'string' && references.get(id) === 1),
        'unresolved point identity',
      )
      tables.set(n, ids.length)
      return ids.length
    }
  }
  throw Error('Blender exchange refused: missing point ID table')
}

function floatValues(input: Accessor) {
  const size = input.getElementSize(),
    out = new Float32Array(input.getCount() * size)
  const value: number[] = []
  for (let i = 0; i < input.getCount(); i++) {
    input.getElement(i, value)
    for (let j = 0; j < size; j++) out[i * size + j] = value[j]
  }
  requireValid(out.every(Number.isFinite), 'nonfinite attribute')
  return out
}

export async function prepareExchange(bytes: Uint8Array) {
  const { json, bin } = inspect(bytes)
  const original = await readScanGlb(bytes)
  const root = original.getRoot(),
    nodes = root.listNodes(),
    revision = digest(bytes)
  const carrier = new Document(),
    scene = carrier.createScene('Scan'),
    buffer = carrier.createBuffer()
  const attribute = (
    a: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
    type: 'SCALAR' | 'VEC3' | 'VEC4' = 'SCALAR',
  ) => carrier.createAccessor().setType(type).setArray(a).setBuffer(buffer)
  const signatures = new Set<string>()
  const tables = new Map<Node, number>()
  const assignments = new Map<string, { offset: number; stride: number; values: Float32Array }>()
  let vertices = 0,
    objects = 0,
    corners = 0,
    points = 0,
    taggedPoints = 0
  const copies = nodes.map((source, index) => {
    const extras = source.getExtras()
    // Stable identity is scoped by scan. Display names and pivots are not identities.
    if (extras.objectId !== undefined) {
      const id = JSON.stringify([extras.scanId ?? null, extras.objectId])
      requireValid(
        typeof extras.objectId === 'string' && extras.objectId.length > 0 && !signatures.has(id),
        'ambiguous object ID',
      )
      signatures.add(id)
      objects++
    }
    const evidence = JSON.stringify(extras)
    const copy = carrier
      .createNode((source.getName() || 'Part').slice(0, 44) + ' • ' + index)
      .setTranslation(source.getTranslation())
      .setRotation(source.getRotation())
      .setScale(source.getScale())
      .setExtras({
        scanRevision: revision,
        scanKey: 'n' + index,
        scanEvidence: evidence,
        ...Object.fromEntries(
          ['label', 'objectId', 'targetId', 'thingId']
            .filter((k) => typeof extras[k] === 'string')
            .map((k) => [k, extras[k]]),
        ),
      })
    requireValid(copy.getMatrix().every(Number.isFinite), 'node transform')
    const parts = source.getMesh()?.listPrimitives() ?? []
    for (const [j, part] of parts.entries()) {
      const key = 'n' + index + '.' + j
      const target =
        parts.length === 1 ? copy : carrier.createNode(key).setExtras({ scanRevision: revision, scanKey: key })
      if (target !== copy) copy.addChild(target)
      const pos = part.getAttribute('POSITION'),
        mode = part.getMode()
      requireValid(
        pos && pos.getType() === 'VEC3' && !part.listTargets().length && [0, 1, 3, 4].includes(mode),
        'unsupported primitive',
      )
      const count = pos.getCount()
      vertices += count
      requireValid(count > 0 && vertices <= MAX_VERTICES, 'vertex budget')
      if (mode === Primitive.Mode.POINTS) points += count
      const p = carrier
        .createPrimitive()
        .setMode(mode)
        .setAttribute('POSITION', attribute(floatValues(pos), 'VEC3'))
      const indices = part.getIndices()
      if (indices)
        requireValid(
          !indices.getNormalized() &&
            indices.getType() === 'SCALAR' &&
            [5121, 5123, 5125].includes(indices.getComponentType()),
          'index type',
        )
      const indexCount = indices?.getCount() ?? count
      corners += mode === Primitive.Mode.LINE_STRIP ? 2 * (indexCount - 1) : indexCount
      requireValid(
        corners <= MAX_VERTICES * 6 && (mode !== Primitive.Mode.LINE_STRIP || indexCount >= 2),
        'index budget',
      )
      const ids = Uint32Array.from({ length: indexCount }, (_, i) => indices?.getScalar(i) ?? i)
      requireValid(
        ids.every((id) => id < count),
        'index range',
      )
      if (mode === Primitive.Mode.LINE_STRIP) {
        const edges = Uint32Array.from({ length: 2 * (ids.length - 1) }, (_, i) => ids[Math.ceil(i / 2)])
        p.setMode(Primitive.Mode.LINES).setIndices(attribute(edges))
      } else if (indices) p.setIndices(attribute(ids))
      if (mode === Primitive.Mode.POINTS) {
        requireValid(!indices || (ids.length === count && ids.every((v, i) => i === v)), 'noncanonical point order')
        p.setAttribute('_SCAN_INDEX', attribute(Float32Array.from({ length: count }, (_, i) => i)))
      }
      const field = part.getAttribute('_SCAN_TAG')
      if (field) {
        const limit = tagDictionary(source, tables)
        requireValid(
          mode === 0 &&
            field.getCount() === count &&
            field.getType() === 'SCALAR' &&
            !field.getNormalized() &&
            field.getComponentType() === 5123,
          'point tag storage',
        )
        const values = floatValues(field)
        requireValid(
          values.every((v) => Number.isSafeInteger(v) && v >= 0 && v < limit),
          'tag index range',
        )
        p.setAttribute('_SCAN_TAG', attribute(values))
        const raw = json.meshes![json.nodes![index].mesh!].primitives[j]
        const a = json.accessors![raw.attributes._SCAN_TAG],
          view = json.bufferViews![a.bufferView!]
        requireValid(
          view && !a.sparse && !raw.extensions?.KHR_draco_mesh_compression,
          'compressed or sparse tag storage',
        )
        const offset = bin + (view.byteOffset ?? 0) + (a.byteOffset ?? 0),
          stride = view.byteStride ?? 2
        requireValid(
          offset >= bin && stride >= 2 && offset + (count - 1) * stride + 2 <= bytes.byteLength,
          'tag offsets',
        )
        assignments.set(target.getExtras().scanKey as string, { offset, stride, values })
        taggedPoints += count
      }
      const color = part.getAttribute('COLOR_0')
      if (color && color.getCount() === count && (color.getType() === 'VEC3' || color.getType() === 'VEC4'))
        p.setAttribute('COLOR_0', attribute(floatValues(color), color.getType() as 'VEC3' | 'VEC4'))
      target.setMesh(carrier.createMesh(key).addPrimitive(p))
    }
    return copy
  })
  requireValid(vertices > 0, 'empty scene')
  const lookup = new Map(nodes.map((n, i) => [n, copies[i]]))
  for (const [i, n] of nodes.entries()) {
    const parent = n.getParentNode()
    if (parent) lookup.get(parent)!.addChild(copies[i])
    else scene.addChild(copies[i])
  }
  const working = await new NodeIO().writeBinary(carrier)
  requireValid(working.byteLength <= MAX_BYTES, 'working copy budget')
  return { working, revision, assignments, objects, points, taggedPoints, vertices }
}

function keyedNodes(doc: Document) {
  const nodes = new Map<string, Node>()
  for (const node of doc.getRoot().listNodes()) {
    const key = node.getExtras().scanKey
    requireValid(typeof key === 'string' && !nodes.has(key), 'missing or duplicate node identity')
    nodes.set(key, node)
  }
  return nodes
}

function pointDelta(a: number[], b: number[], ma: number[], mb: number[]) {
  const axis = (k: number) =>
    a[0] * ma[k] +
    a[1] * ma[k + 4] +
    a[2] * ma[k + 8] +
    ma[k + 12] -
    (b[0] * mb[k] + b[1] * mb[k + 4] + b[2] * mb[k + 8] + mb[k + 12])
  return Math.hypot(axis(0), axis(1), axis(2))
}

/** Validate all correspondences against a fresh, trusted source, never against identities
 * supplied by an editor. An unchanged return is a lossless round trip. An edit is a proposal
 * for review, never material to overwrite survey geometry, imagery or a Memory observation. */
export async function restoreExchange(source: Uint8Array, returned: Uint8Array) {
  const { working, revision, assignments, objects, points, taggedPoints, vertices } = await prepareExchange(source)
  inspect(returned)
  const io = new NodeIO()
  const before = keyedNodes(await io.readBinary(working)),
    after = keyedNodes(await io.readBinary(returned))
  requireValid(before.size === after.size, 'node count')
  const bytes = new Uint8Array(source)
  const output = new DataView(bytes.buffer)
  let maxWorldDeltaM = 0
  for (const [key, node] of before) {
    const copy = after.get(key)
    requireValid(copy && isDeepStrictEqual(copy.getExtras(), node.getExtras()), 'missing or changed evidence at ' + key)
    requireValid(
      copy.getParentNode()?.getExtras().scanKey === node.getParentNode()?.getExtras().scanKey,
      'detached child',
    )
    const ma = node.getWorldMatrix(),
      mb = copy.getWorldMatrix()
    requireValid(
      ma.every((v, i) => Math.abs(v - mb[i]) <= EPS),
      'changed transform at ' + key,
    )
    maxWorldDeltaM = Math.max(maxWorldDeltaM, pointDelta([0, 0, 0], [0, 0, 0], ma, mb))
    requireValid(maxWorldDeltaM <= EPS, 'moved anchor at ' + key)
    const a = node.getMesh()?.listPrimitives() ?? [],
      b = copy.getMesh()?.listPrimitives() ?? []
    requireValid(a.length === b.length, 'mesh count at ' + key)
    if (!a.length) continue
    const left = a[0],
      right = b[0],
      cloud = left.getMode() === Primitive.Mode.POINTS
    const p = left.getAttribute('POSITION'),
      q = right.getAttribute('POSITION')
    requireValid(
      p &&
        q &&
        q.getType() === 'VEC3' &&
        q.getCount() <= MAX_VERTICES &&
        right.getMode() === left.getMode() &&
        !right.listTargets().length,
      'geometry type at ' + key,
    )
    const ai = left.getIndices(),
      bi = right.getIndices()
    const n = ai?.getCount() ?? p.getCount()
    requireValid(n === (bi?.getCount() ?? q.getCount()) && n <= MAX_VERTICES * 6, 'topology size at ' + key)
    const order = right.getAttribute('_SCAN_INDEX'),
      tags = right.getAttribute('_SCAN_TAG'),
      table = assignments.get(key)
    if (cloud)
      requireValid(
        order &&
          q.getCount() === p.getCount() &&
          order.getCount() === p.getCount() &&
          order.getType() === 'SCALAR' &&
          order.getComponentType() === 5126,
        'point provenance at ' + key,
      )
    requireValid(Boolean(table) === Boolean(tags), 'missing or unexpected point tags')
    if (tags && table)
      requireValid(
        tags.getCount() === p.getCount() &&
          tags.getComponentType() === 5126 &&
          tags.getType() === 'SCALAR' &&
          !tags.getNormalized(),
        'point attribute type',
      )
    // Blender compacts unused triangle vertices. Require one-to-one correspondence
    // of every indexed corner and its world position, and strict order on clouds.
    const forward = new Uint32Array(p.getCount()),
      reverse = new Uint32Array(q.getCount())
    const x: number[] = [],
      y: number[] = []
    for (let i = 0; i < n; i++) {
      const u = ai?.getScalar(i) ?? i,
        v = bi?.getScalar(i) ?? i
      requireValid(
        Number.isSafeInteger(u) && Number.isSafeInteger(v) && u >= 0 && v >= 0 && u < p.getCount() && v < q.getCount(),
        'invalid index',
      )
      if (cloud) requireValid(v === i && order!.getScalar(i) === i, 'point order changed')
      if (tags && table) {
        const tag = tags.getScalar(i)
        requireValid(Number.isSafeInteger(tag) && tag === table.values[i], 'point membership changed')
        output.setUint16(table.offset + i * table.stride, tag, true)
      }
      if (forward[u] || reverse[v]) {
        requireValid(forward[u] === v + 1 && reverse[v] === u + 1, 'remeshed topology')
        continue
      }
      forward[u] = v + 1
      reverse[v] = u + 1
      p.getElement(u, x)
      q.getElement(v, y)
      maxWorldDeltaM = Math.max(maxWorldDeltaM, pointDelta(x, y, ma, mb))
      requireValid(maxWorldDeltaM <= EPS, 'moved geometry at ' + key)
    }
    requireValid(
      reverse.every((v) => v !== 0),
      'unmatched returned vertices',
    )
  }
  // The canonical representation owns extensions, textures, pose history and source
  // precision. Only the checked float labels are written back into their uint16 slots.
  requireValid(digest(bytes) === revision, 'lossless restoration failed')
  return {
    bytes,
    report: {
      schemaVersion: 1,
      sourceRevision: revision,
      returnRevision: digest(returned),
      nodes: before.size,
      objects,
      points,
      taggedPoints,
      vertices,
      maxWorldDeltaM,
      roundTrip: 'verified' as const,
    },
  }
}
