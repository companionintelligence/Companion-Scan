/** A made-up vector tile in the OpenMapTiles schema: a lake, a street across the middle with a name, and a town. */
import Pbf from 'pbf'

const EXTENT = 4096
const zigzag = (n: number): number => (n << 1) ^ (n >> 31)

interface MadeFeature { type: 1 | 2 | 3; points: Array<[number, number]>; props: Record<string, string | number> }

function geometry({ type, points }: MadeFeature): number[] {
  const out: number[] = []
  let [x, y] = [0, 0]
  const to = ([px, py]: [number, number]) => {
    out.push(zigzag(px - x), zigzag(py - y))
    ;[x, y] = [px, py]
  }
  out.push((1 << 3) | 1)
  to(points[0]!)
  if (points.length > 1) {
    out.push(((points.length - 1) << 3) | 2)
    points.slice(1).forEach(to)
  }
  if (type === 3) out.push((1 << 3) | 7)
  return out
}

/** The layers as the bytes a tile host sends. */
export function vectorTile(layers: Record<string, MadeFeature[]>): Uint8Array {
  const tile = new Pbf()
  for (const [name, features] of Object.entries(layers)) {
    tile.writeMessage(3, (_: null, layer: Pbf) => {
      const keys: string[] = []
      const values: Array<string | number> = []
      layer.writeStringField(1, name)
      for (const feature of features) {
        const tags = Object.entries(feature.props).flatMap(([key, value]) => {
          if (!keys.includes(key)) keys.push(key)
          if (!values.includes(value)) values.push(value)
          return [keys.indexOf(key), values.indexOf(value)]
        })
        layer.writeMessage(2, (__: null, out: Pbf) => {
          out.writePackedVarint(2, tags)
          out.writeVarintField(3, feature.type)
          out.writePackedVarint(4, geometry(feature))
        }, null)
      }
      for (const key of keys) layer.writeStringField(3, key)
      for (const value of values) {
        layer.writeMessage(4, (__: null, out: Pbf) => {
          if (typeof value === 'string') out.writeStringField(1, value)
          else out.writeVarintField(4, value)
        }, null)
      }
      layer.writeVarintField(5, EXTENT)
      layer.writeVarintField(15, 2)
    }, null)
  }
  return tile.finish()
}

/** One tile with something of each kind in it. */
export const streetTile = (): Uint8Array => vectorTile({
  water: [{ type: 3, points: [[0, 0], [4096, 0], [4096, 1024], [0, 1024]], props: { class: 'lake' } }],
  transportation: [{ type: 2, points: [[0, 2048], [4096, 2048]], props: { class: 'primary' } }],
  transportation_name: [{ type: 2, points: [[0, 2048], [4096, 2048]], props: { class: 'primary', name: 'Made-up Road' } }],
  place: [{ type: 1, points: [[2048, 3072]], props: { class: 'town', name: 'Sampleton', rank: 5 } }],
})
