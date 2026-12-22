/** Synthetic account source, no device, network, or real credentials. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { McpServer as LegacyServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import type { AccountWalk } from '../../../server/agent_mcp/account_source.ts'
import { accountScope, accountTools } from '../../../server/agent_mcp/account_tools.ts'

const scan = 'S' + 'A'.repeat(24)
const other = 'S' + 'B'.repeat(24)
const jpeg = '/9j/4AD/2Q=='

function fixture(photos = false) {
  const extra = { owner: 'private-owner', filename: 'private-file', geoAddress: 'private-street' }
  const walk: AccountWalk = {
    ...extra,
    scan,
    name: 'Kitchen',
    uploadedAt: '2026-01-01T00:00:00.000Z',
    types: ['chair', 'sink'],
    hasPlan: true,
    partial: true,
    frames: Array.from({ length: 52 }, (_, i) => i * 2),
    objects: [
      { ...extra, id: 'T1', label: 'sink', u: 0, v: 0, up: 0, insideMappedFloor: false, floorPatchOffsetM: -0.041 },
      { id: 'T2', label: 'chair', u: 3, v: -4, up: 12, confidence: 0.8 },
      { id: 'T3', label: 'sink', u: 2, v: 3 },
    ],
    unaligned: false,
    areaM2: 8,
    ceilingHeightM: 2.5,
    outlines: [
      [
        [0, 0],
        [4, 0],
        [4, -4],
      ],
    ],
    walls: [[0, 0, 4, 0]],
    openings: [],
    missingCoverage: ['walls'],
    possibleMultipleLevels: true,
  }
  const bare: AccountWalk = {
    ...walk,
    scan: other,
    hasPlan: false,
    name: undefined,
    frames: [],
    objects: [
      { id: 'T1', label: 'sink' },
      { id: 'T2', label: 'chair' },
    ],
    areaM2: null,
    ceilingHeightM: null,
    outlines: [],
    walls: [],
    missingCoverage: ['floor'],
  }
  const reads: string[] = []
  let available = true
  const source = {
    async list(offset = 0, limit = 25) {
      reads.push('list')
      if (!available) throw Error('private-owner denied')
      const all = [walk, bare]
      return {
        ...extra,
        scans: all.slice(offset, offset + limit),
        offset,
        total: all.length,
        withFloorPlan: all.filter((w) => w.hasPlan).length,
        nextOffset: offset + limit < all.length ? offset + limit : null,
      }
    },
    async get(alias: string) {
      reads.push('get')
      return available ? ([walk, bare].find((w) => w.scan === alias) ?? null) : null
    },
    async photo(alias: string, frame: number) {
      reads.push('photo')
      return available && alias === scan && frame === 2 ? jpeg : null
    },
  }
  const tools = accountTools(source, photos)
  const call = async (name: string, args: object) => {
    const fn = tools.find(([n]) => n === name)![2]
    const result = await fn(args)
    assert.doesNotMatch(JSON.stringify(result), /private-/)
    return result
  }
  const read = async (name: string, args: object) => {
    const result = await call(name, args)
    assert.ok('structuredContent' in result, JSON.stringify(result.content[0]))
    const first = result.content[0]!
    assert.equal(first.type, 'text')
    assert.equal(first.text, JSON.stringify(result.structuredContent))
    return JSON.parse(first.text)
  }
  return {
    walk,
    bare,
    reads,
    tools,
    call,
    read,
    revoke() {
      available = false
    },
  }
}

test('list_scans pages through walks without geometry and does not disclose frames, objects or storage metadata', async () => {
  const { read, walk } = fixture(true)
  walk.types = Array.from({ length: 12 }, (_, i) => 'type' + i)
  walk.partial = false
  const page = await read('list_scans', { limit: 1 })
  assert.equal(page.total, 2)
  assert.equal(page.nextOffset, 1)
  assert.deepEqual(page.scans, [
    {
      scan,
      name: 'Kitchen',
      uploadedAt: walk.uploadedAt,
      hasPlan: true,
      types: walk.types,
      partial: false,
    },
  ])
  const next = await read('list_scans', { offset: page.nextOffset })
  assert.equal(next.nextOffset, null)
  assert.equal(next.scans[0].scan, other)
  assert.equal(next.scans[0].hasPlan, false)
  const inventory = await read('inventory', { scan: other })
  assert.deepEqual(inventory.types, ['chair', 'sink'])
  assert.equal(inventory.verifiedCountStatus, 'unknown')
  assert.equal((await read('floor_plan', { scan: other })).walkAreaM2, null)
  assert.equal((await read('measure', { scan: other })).ceilingHeightM, null)
})

test('extra identities, paths, invalid paging and invalid frame arguments fail before any account operation', async () => {
  const { reads, call } = fixture(true)
  for (const [name, args] of [
    ['list_scans', { sub: 'somebody' }],
    ['list_scans', { offset: -1 }],
    ['list_scans', { limit: 51 }],
    ['list_scans', { offset: 1.5 }],
    ['list_scans', { limit: 0 }],
    ['inventory', { scan: '../../test' }],
    ['inventory', { scan, user: 1 }],
    ['measure', { scan, from: 'chair' }],
    ['measure', { scan, to: 'T2' }],
    ['floor_plan', { scan, segments: true, segmentOffset: -1 }],
    ['object_locations', { scan, label: ' ' }],
    ['photo', { scan, frame: -1 }],
    ['photo', { scan, frame: 100000 }],
    ['photo', { scan }],
    ['photo', { scan, frame: 1, url: 'https://invalid.example' }],
  ] as const) {
    assert.ok('isError' in (await call(name, args)), name)
  }
  assert.deepEqual(reads, [])
})

test('repeated tags and empty results never imply fixture counts and preserve edge evidence', async () => {
  const { read } = fixture()
  const locations = await read('object_locations', { scan, label: 'Sink' })
  assert.equal(locations.objects.length, 2)
  assert.equal(locations.objects[0].insideMappedFloor, false)
  assert.equal(locations.objects[0].floorPatchOffsetM, -0.041)
  assert.equal(locations.objects[0].up, 0)
  assert.equal(locations.coverageVerified, false)
  const missing = await read('object_locations', { scan, label: 'fridge' })
  assert.deepEqual(missing.objects, [])
  for (const reply of [locations, missing]) {
    assert.equal(reply.physicalCount, null)
    assert.equal(reply.numericCountSupported, false)
    assert.equal(reply.verifiedCountStatus, 'unknown')
  }
})

test('measure requires distinct unambiguous positions in one metric tracking frame', async () => {
  const { read, call, walk } = fixture()
  const measured = await read('measure', { scan, from: 'T1', to: 'chair' })
  assert.equal(measured.planarDistanceM, 5)
  assert.equal(measured.spatialDistanceM, 13)
  assert.match(measured.basis, /aisle width/)
  assert.equal((await read('measure', { scan, from: 'T3', to: 'T2' })).spatialDistanceM, undefined)
  for (const args of [
    { scan, from: 'sink', to: 'chair' },
    { scan, from: 'T2', to: 'chair' },
    { scan: other, from: 'T1', to: 'T2' },
  ])
    assert.ok('isError' in (await call('measure', args)))
  walk.unaligned = true
  assert.ok('isError' in (await call('measure', { scan, from: 'T1', to: 'T2' })))
  const hidden = await read('object_locations', { scan, label: 'T1' })
  assert.match(hidden.trackingWarning, /Tracking/)
  assert.deepEqual(hidden.objects, [{ id: 'T1', label: 'sink', insideMappedFloor: null }])
})

test('floor pages preserve complete polygons, optional segments and provisional coverage', async () => {
  const { walk, read } = fixture()
  walk.outlines = Array.from({ length: 2 }, () =>
    Array.from({ length: 512 }, (_, i) => [Math.cos((i * Math.PI) / 256), Math.sin((i * Math.PI) / 256)]),
  )
  walk.walls = Array.from({ length: 129 }, (_, i) => [i + Math.PI, -Math.E, i + Math.E, Math.PI])
  walk.openings = walk.walls.slice(0, 81)
  const summary = await read('floor_plan', { scan })
  assert.equal(summary.walls, undefined)
  assert.equal(summary.wallFragments, 129)
  assert.equal(summary.possibleMultipleLevels, true)
  assert.deepEqual(summary.missingCoverage, ['walls'])
  const one = await read('floor_plan', { scan, segments: true })
  assert.equal(one.nextOutlineOffset, 1)
  assert.equal(one.nextSegmentOffset, 80)
  const two = await read('floor_plan', {
    scan,
    segments: true,
    outlineOffset: one.nextOutlineOffset,
    segmentOffset: one.nextSegmentOffset,
  })
  assert.equal(two.nextOutlineOffset, null)
  assert.equal(two.nextSegmentOffset, null)
  assert.deepEqual([...one.outlines, ...two.outlines], walk.outlines)
  assert.deepEqual([...one.walls, ...two.walls], walk.walls)
  assert.deepEqual([...one.openings, ...two.openings], walk.openings)
})

test('photos require a separate opt-in and every read checks current source access', async () => {
  const off = fixture()
  assert.deepEqual(
    off.tools.map(([name]) => name),
    ['list_scans', 'inventory', 'object_locations', 'measure', 'floor_plan'],
  )
  assert.equal((await off.read('inventory', { scan })).frames, undefined)
  assert.ok('isError' in (await off.call('inventory', { scan, frameOffset: 1 })))
  const { tools, read, call, revoke } = fixture(true)
  assert.equal(tools.at(-1)![0], 'photo')
  const first = await read('inventory', { scan })
  assert.equal(first.frames.length, 50)
  const rest = await read('inventory', { scan, frameOffset: first.nextFrameOffset })
  assert.deepEqual(rest.frames, [100, 102])
  assert.equal(rest.nextFrameOffset, null)
  assert.ok('isError' in (await call('photo', { scan, frame: 8 })))
  const shot = await call('photo', { scan, frame: 2 })
  assert.deepEqual(shot.content[1], { type: 'image', mimeType: 'image/jpeg', data: jpeg })
  assert.doesNotMatch(JSON.stringify(shot.content[0]), /jpeg|\/9j\//)
  revoke()
  for (const [name] of tools) {
    const result = await call(name, name === 'list_scans' ? {} : name === 'photo' ? { scan, frame: 2 } : { scan })
    assert.ok('isError' in result)
  }
})

test('legacy and direct MCP discovery expose the same read-only account tools without naming the owner or scans', async () => {
  const { tools, reads } = fixture(true)
  const info = { name: 'account-check', version: '1' }
  async function legacy(request: Request) {
    const server = new LegacyServer(info)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    for (const [name, spec, fn] of tools) server.registerTool(name, spec, fn)
    await server.connect(transport)
    try {
      return await transport.handleRequest(request)
    } finally {
      await server.close()
    }
  }
  const direct = createMcpHandler(
    () => {
      const server = new McpServer(info, { logger: {} })
      for (const [name, spec, fn] of tools) server.registerTool(name, spec, fn)
      return server
    },
    { legacy: 'reject', responseMode: 'json', maxSubscriptions: 0, logger: {} },
  )
  const version = '2026-07-28'
  const envelope = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': info,
  }
  try {
    for (const modern of [false, true]) {
      const post = async (name?: string) => {
        const method = name ? 'tools/call' : 'tools/list'
        const params = { ...(modern ? { _meta: envelope } : {}), ...(name ? { name, arguments: { scan } } : {}) }
        const request = new Request('https://library.example/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...(modern
              ? { 'mcp-protocol-version': version, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}) }
              : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        })
        const res = await (modern ? direct.fetch(request) : legacy(request))
        assert.equal(res.status, 200)
        const body = (await res.json()) as {
          result: {
            tools: {
              name: string
              annotations: { readOnlyHint: boolean; destructiveHint: boolean }
              _meta: { securitySchemes: unknown }
            }[]
            structuredContent: { types: string[] }
          }
        }
        return body.result
      }
      const result = await post()
      assert.deepEqual(
        result.tools.map((t: { name: string }) => t.name),
        tools.map(([name]) => name),
      )
      assert.ok(!JSON.stringify(result).includes(scan))
      for (const item of result.tools) {
        assert.equal(item.annotations.readOnlyHint, true)
        assert.equal(item.annotations.destructiveHint, false)
        assert.deepEqual(item._meta.securitySchemes, [{ type: 'oauth2', scopes: [accountScope] }])
      }
      assert.deepEqual((await post('inventory')).structuredContent.types, ['chair', 'sink'])
    }
    assert.deepEqual(reads, ['get', 'get'])
  } finally {
    await direct.close()
  }
})

test('late detections remain addressable, even when a label spans several pages', async () => {
  const { walk, read } = fixture()
  walk.objects = Array.from({ length: 299 }, (_, i) => ({ id: 'T' + (i + 1), label: i === 298 ? 'stove' : 'chair' }))
  const first = await read('object_locations', { scan })
  assert.equal(first.nextOffset, 50)
  assert.equal(first.objects.length, 50)
  const end = await read('object_locations', { scan, offset: 250 })
  assert.equal(end.nextOffset, null)
  assert.equal(end.objects.at(-1).id, 'T299')
  const unique = await read('object_locations', { scan, label: 'stove' })
  assert.equal(unique.objects[0].id, 'T299')
  const last = await read('object_locations', { scan, label: 'chair', offset: 250 })
  assert.equal(last.objects.length, 48)
  assert.equal(last.nextOffset, null)
})
