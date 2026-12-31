/** The vector basemap's drawing (src/geo/vector-tiles.ts), on a made-up tile and a canvas that writes down what it is asked. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVectorTiles, readVectorTile } from '../../../src/geo/vector-tiles.ts'
import { openVectorTiles } from '../../../src/geo/basemap-layer.ts'
import { basemapFromEnv } from '../../../src/geo/tile-source.ts'
import { streetTile } from '../../support/vector-tile.ts'

test('a tile is read by layer, with its shapes on the square that was asked for', () => {
  const layers = readVectorTile(streetTile(), 512)
  assert.deepEqual([...layers.keys()].sort(), ['place', 'transportation', 'transportation_name', 'water'])
  const [road] = layers.get('transportation')!
  assert.equal(road!.props.class, 'primary')
  assert.deepEqual(road!.geom[0]!.map(({ x, y }) => [x, y]), [[0, 256], [512, 256]])
  assert.deepEqual(road!.bbox, { minX: 0, minY: 256, maxX: 512, maxY: 256 })
  assert.equal(readVectorTile(new Uint8Array(), 512).size, 0, 'an empty tile is a tile with nothing in it')
})

/** A canvas whose context records each fill and stroke with the colour it was made in. */
function paperCanvas() {
  const painted: string[] = []
  const state: Record<string, unknown> = {}
  const context = new Proxy(state, {
    get: (target, key: string) => key in target ? target[key] : (...args: unknown[]) => {
      if (key === 'fill' || key === 'fillRect') painted.push(`fill ${String(target.fillStyle)}`)
      if (key === 'stroke') painted.push(`stroke ${String(target.strokeStyle)}`)
      if (key === 'fillText') painted.push(`text ${String(args[0])}`)
      return key === 'measureText' ? { width: 40, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 } : undefined
    },
    set: (target, key: string, value) => { target[key] = value; return true },
  })
  return { painted, canvas: { width: 0, height: 0, getContext: () => context } }
}

async function withPaper<T>(run: (painted: string[]) => Promise<T>): Promise<T> {
  const { painted, canvas } = paperCanvas()
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => canvas } })
  try {
    return await run(painted)
  } finally {
    if (before) Object.defineProperty(globalThis, 'document', before)
    else delete (globalThis as { document?: unknown }).document
  }
}

test('a picture has land, water and the road over its edge, and no names; light and dark are different colours', async () => {
  const [light, dark] = await Promise.all((['light', 'dark'] as const).map((theme) => withPaper(async (painted) => {
    await createVectorTiles({ load: async () => streetTile(), maxZoom: 14, theme, language: 'en' }).picture({ z: 15, x: 4, y: 6 }, 512)
    return painted
  })))
  for (const painted of [light!, dark!]) {
    assert.equal(painted.length, 4, painted.join(', '))
    assert.match(painted[0]!, /^fill/, 'the land first')
    assert.match(painted[1]!, /^fill/, 'then the water')
    assert.match(painted[2]!, /^stroke/, 'then the edge of the road')
    assert.match(painted[3]!, /^stroke/, 'and the road on it')
    assert.equal(new Set(painted.map((line) => line.split(' ')[1])).size, 4, 'each in its own colour')
  }
  assert.notDeepEqual(light, dark)
})

test('a view closer than the provider goes is drawn from its deepest tile, and four of a tile\'s pictures ask once', async () => {
  const asked: string[] = []
  await withPaper(async () => {
    const tiles = createVectorTiles({ load: async ({ z, x, y }) => { asked.push(`${z}/${x}/${y}`); return streetTile() }, maxZoom: 14, theme: 'dark', language: 'en' })
    await Promise.all([[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => tiles.picture({ z: 19, x: x!, y: y! }, 256)))
  })
  assert.deepEqual(asked, ['14/0/0'])
})

test('the Scan server\'s tiles are asked for twice before one counts as missing, and an error page is never drawn', async (t) => {
  const answers = [new Response('no', { status: 502 }), new Response(streetTile() as BodyInit), new Response('<html>'), new Response('<html>')]
  const asked: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => { asked.push(url); return answers.shift()! })
  t.mock.method(globalThis, 'setTimeout', (run: () => void) => { queueMicrotask(run); return 0 })
  const heard: boolean[] = []
  const tiles = await openVectorTiles(basemapFromEnv(() => undefined), { sign: (url: string) => `${url}?signed`, credentials: 'include' } as never, 'dark', (loaded) => heard.push(loaded))
  await withPaper(async () => {
    await tiles.picture({ z: 3, x: 0, y: 0 }, 256)
    await assert.rejects(tiles.picture({ z: 3, x: 4, y: 0 }, 256), /No map tile/)
  })
  assert.deepEqual(heard, [true, false])
  assert.deepEqual(asked, ['/map-tiles/2/0/0?signed', '/map-tiles/2/0/0?signed', '/map-tiles/2/2/0?signed', '/map-tiles/2/2/0?signed'])
})
