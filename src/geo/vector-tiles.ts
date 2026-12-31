/**
 * Draws a vector basemap: map tiles that hold roads, water and names, not a picture of them.
 *
 * The tiles are in the OpenMapTiles schema (https://openmaptiles.org/schema/), and this file is their style, in the app's own
 * colours, light and dark. protomaps-leaflet lays out and paints; reading a tile is done here, because that library's reader
 * takes a refusal for a map and cannot send what the Scan server's own route needs (./tile-access.ts).
 *
 * Loaded with the first vector map that is drawn (src/geo/basemap-layer.ts, src/viewer/map-plane-panel.ts), and not before.
 */
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import {
  CenteredTextSymbolizer,
  exp,
  Labelers,
  LineLabelSymbolizer,
  LineLabelPlacement,
  LineSymbolizer,
  paint,
  PolygonSymbolizer,
  TileCache,
  View,
  type Feature,
  type LabelRule,
  type PaintRule,
  type PreparedTile,
  type Zxy,
} from 'protomaps-leaflet'

type LeafletModule = typeof import('leaflet')
type GridLayer = import('leaflet').GridLayer
type GridLayerOptions = import('leaflet').GridLayerOptions

/** Side of a drawn tile, in CSS pixels. */
const TILE_PX = 256
/** A drawn tile takes its data from one zoom out, so four share one request: what the library and its label layout expect. */
const LEVEL_DIFF = 1
/** How many tiles' labels are laid out at once, as the library's own layer has it. */
const LABELED_TILES = 16
/** How far outside a tile things are still drawn, so a wide road or a name does not stop at its edge. */
const BUFFER_PX = 16

const POINT = 1
const LINE = 2
const POLYGON = 3

interface Palette {
  land: string
  green: string
  water: string
  building: string
  buildingEdge: string
  road: string
  roadEdge: string
  highway: string
  path: string
  border: string
  text: string
  quietText: string
  waterText: string
}

const LIGHT: Palette = {
  land: '#f0f5f2',
  green: '#d5eadd',
  water: '#b5dbe6',
  building: '#e6ede9',
  buildingEdge: '#d8e1dc',
  road: '#ffffff',
  roadEdge: '#c9d6cf',
  highway: '#f7e3b4',
  path: '#b3c2ba',
  border: '#94a69e',
  text: '#1d3a40',
  quietText: '#4d635c',
  waterText: '#22616f',
}

const DARK: Palette = {
  land: '#0c2a34',
  green: '#113a37',
  water: '#061a26',
  building: '#11363f',
  buildingEdge: '#19444f',
  road: '#34606b',
  roadEdge: '#0a222b',
  highway: '#6b6a4c',
  path: '#2c5560',
  border: '#54767f',
  text: '#e8f2f4',
  quietText: '#b3c8cd',
  waterText: '#8fc3d2',
}

// ── The style ─────────────────────────────────────────────────────────────────

const is = (key: string, ...values: string[]) => (_zoom: number, feature: Feature): boolean => values.includes(String(feature.props[key]))
const line = (...classes: string[]) => (_zoom: number, feature: Feature): boolean =>
  feature.geomType === LINE && classes.includes(String(feature.props.class))

const HIGHWAYS = ['motorway', 'trunk']
const MAIN_ROADS = ['primary', 'secondary', 'tertiary']
const STREETS = ['minor', 'busway', 'raceway']
const SERVICE = ['service', 'track']

/** Widths in CSS pixels by zoom, from a line on a city map to a carriageway beside a house. */
const HIGHWAY_WIDTH = exp(1.5, [[5, 0.6], [10, 2], [14, 6], [17, 18], [19, 42]])
const MAIN_WIDTH = exp(1.5, [[8, 0.5], [12, 2], [14, 4.5], [17, 14], [19, 34]])
const STREET_WIDTH = exp(1.5, [[12, 0.6], [14, 2.5], [17, 10], [19, 26]])
const SERVICE_WIDTH = exp(1.5, [[13, 0.5], [15, 2], [17, 5], [19, 14]])

function paintRules(colour: Palette): PaintRule[] {
  const fill = (dataLayer: string, color: string, filter?: PaintRule['filter'], minzoom?: number): PaintRule => ({
    dataLayer,
    symbolizer: new PolygonSymbolizer({ fill: color }),
    filter: (zoom, feature) => feature.geomType === POLYGON && (filter?.(zoom, feature) ?? true),
    ...(minzoom === undefined ? {} : { minzoom }),
  })
  const roads: Array<{ classes: string[]; width: (zoom: number) => number; color: string; minzoom: number }> = [
    { classes: SERVICE, width: SERVICE_WIDTH, color: colour.road, minzoom: 14 },
    { classes: STREETS, width: STREET_WIDTH, color: colour.road, minzoom: 12 },
    { classes: MAIN_ROADS, width: MAIN_WIDTH, color: colour.road, minzoom: 8 },
    { classes: HIGHWAYS, width: HIGHWAY_WIDTH, color: colour.highway, minzoom: 5 },
  ]
  const road = (classes: string[], color: string, width: (zoom: number) => number, minzoom: number): PaintRule => ({
    dataLayer: 'transportation',
    symbolizer: new LineSymbolizer({ color, width, lineCap: 'round', lineJoin: 'round' }),
    filter: line(...classes),
    minzoom,
  })
  return [
    fill('landcover', colour.green, is('class', 'wood', 'grass')),
    fill('landuse', colour.green, is('class', 'cemetery', 'pitch', 'playground', 'zoo')),
    fill('park', colour.green),
    fill('water', colour.water),
    {
      dataLayer: 'waterway',
      symbolizer: new LineSymbolizer({ color: colour.water, width: exp(1.5, [[9, 0.5], [14, 2], [18, 8]]) }),
      filter: (_zoom, feature) => feature.geomType === LINE && feature.props.brunnel !== 'tunnel',
    },
    fill('aeroway', colour.building),
    fill('transportation', colour.road, undefined, 14),
    { dataLayer: 'transportation', symbolizer: new LineSymbolizer({ color: colour.path, width: 1 }), filter: line('rail', 'transit'), minzoom: 11 },
    { dataLayer: 'transportation', symbolizer: new LineSymbolizer({ color: colour.path, width: 1.2, dash: [3, 3] }), filter: line('path'), minzoom: 15 },
    // Every edge before any road, so roads that meet join up.
    ...roads.map(({ classes, width, minzoom }) => road(classes, colour.roadEdge, (zoom) => width(zoom) + 2, Math.max(minzoom, 13))),
    ...roads.map(({ classes, color, width, minzoom }) => road(classes, color, width, minzoom)),
    {
      dataLayer: 'building',
      symbolizer: new PolygonSymbolizer({ fill: colour.building, stroke: colour.buildingEdge, width: 1 }),
      minzoom: 14,
    },
    {
      dataLayer: 'boundary',
      symbolizer: new LineSymbolizer({ color: colour.border, width: 1, dash: [4, 3] }),
      filter: (_zoom, feature) => Number(feature.props.admin_level) <= 4 && feature.props.maritime !== 1,
    },
  ]
}

function labelRules(colour: Palette, language: string): LabelRule[] {
  const labelProps = [`name:${language}`, 'name']
  const font = (weight: number, px: number) => `${weight} ${px}px Manrope, system-ui, sans-serif`
  const halo = { stroke: colour.land, width: 3 }
  const place = (classes: string[], weight: number, px: number, zooms: { minzoom?: number; maxzoom?: number }, fill = colour.text): LabelRule => ({
    dataLayer: 'place',
    symbolizer: new CenteredTextSymbolizer({ labelProps, fill, ...halo, font: font(weight, px), lineHeight: 1.2 }),
    filter: is('class', ...classes),
    // The most important first: it keeps its spot when two names meet.
    sort: (a, b) => Number(a.rank ?? 99) - Number(b.rank ?? 99),
    ...zooms,
  })
  const street = (classes: string[], px: number, minzoom: number): LabelRule => ({
    dataLayer: 'transportation_name',
    symbolizer: new LineLabelSymbolizer({ labelProps, fill: colour.quietText, ...halo, font: font(600, px), position: LineLabelPlacement.Center }),
    filter: line(...classes),
    minzoom,
  })
  return [
    place(['country'], 600, 14, { maxzoom: 7 }),
    place(['city'], 600, 16, { minzoom: 4, maxzoom: 14 }),
    place(['town'], 600, 14, { minzoom: 8, maxzoom: 15 }),
    place(['village', 'hamlet', 'suburb'], 600, 13, { minzoom: 11, maxzoom: 16 }),
    place(['neighbourhood', 'quarter'], 500, 12, { minzoom: 13, maxzoom: 17 }, colour.quietText),
    street([...HIGHWAYS, ...MAIN_ROADS], 12, 13),
    street([...STREETS, ...SERVICE], 12, 15),
    {
      dataLayer: 'water_name',
      symbolizer: new CenteredTextSymbolizer({ labelProps, fill: colour.waterText, stroke: colour.water, width: 2, font: font(500, 12) }),
      filter: (_zoom, feature) => feature.geomType === POINT,
      minzoom: 9,
    },
    {
      dataLayer: 'housenumber',
      symbolizer: new CenteredTextSymbolizer({ labelProps: ['housenumber'], fill: colour.quietText, stroke: colour.building, width: 2, font: font(500, 11) }),
      minzoom: 18,
    },
  ]
}

// ── Reading a tile ────────────────────────────────────────────────────────────

/** A tile's features by layer, with their shapes on a square `size` wide. Throws for bytes that are not a vector tile. */
export function readVectorTile(bytes: Uint8Array, size: number): Map<string, Feature[]> {
  const layers = new Map<string, Feature[]>()
  for (const [name, layer] of Object.entries(new VectorTile(new Pbf(bytes)).layers)) {
    const scale = size / layer.extent
    const features: Feature[] = []
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i)
      const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
      let numVertices = 0
      const geom = feature.loadGeometry()
      for (const part of geom) {
        numVertices += part.length
        for (const point of part) {
          point._mult(scale)
          bbox.minX = Math.min(bbox.minX, point.x)
          bbox.minY = Math.min(bbox.minY, point.y)
          bbox.maxX = Math.max(bbox.maxX, point.x)
          bbox.maxY = Math.max(bbox.maxY, point.y)
        }
      }
      features.push({ props: feature.properties, bbox, geomType: feature.type as Feature['geomType'], geom, numVertices })
    }
    layers.set(name, features)
  }
  return layers
}

// ── The tiles ─────────────────────────────────────────────────────────────────

export interface VectorTilesOptions {
  /** One tile's bytes. Rejects when it could not be had. */
  load: (tile: Zxy) => Promise<Uint8Array>
  /** The deepest zoom the provider serves. Closer views are drawn from it, as sharp as any other. */
  maxZoom: number
  theme: 'light' | 'dark'
  /** The page's language, for names that have one in it. */
  language: string
}

export interface VectorTiles {
  /** A Leaflet layer of these tiles, with names. */
  layer(L: LeafletModule, options: GridLayerOptions): GridLayer
  /** One tile as a picture `px` wide, without names: they would lie across the tiles' edges. Rejects when it could not be had. */
  picture(tile: Zxy, px: number): Promise<HTMLCanvasElement>
}

/** A tile on the map, kept so it can be drawn again when a name in it gives way to one that arrived later. */
interface DrawnTile {
  canvas: HTMLCanvasElement
  coords: Zxy
  prepared: PreparedTile
}

export function createVectorTiles(options: VectorTilesOptions): VectorTiles {
  const colour = options.theme === 'light' ? LIGHT : DARK
  const rules = paintRules(colour)
  const source = { get: async (tile: Zxy, size: number) => readVectorTile(await options.load(tile), size) }
  const view = new View(new TileCache(source, TILE_PX << LEVEL_DIFF), options.maxZoom, LEVEL_DIFF)

  const draw = ({ canvas, coords, prepared }: DrawnTile, px: number, labels: ReturnType<Labelers['getIndex']> | null): void => {
    canvas.width = px
    canvas.height = px
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This page has no canvas to draw the map on.')
    context.scale(px / TILE_PX, px / TILE_PX)
    context.fillStyle = colour.land
    context.fillRect(0, 0, TILE_PX, TILE_PX)
    const left = TILE_PX * coords.x
    const top = TILE_PX * coords.y
    const bounds = { minX: left - BUFFER_PX, minY: top - BUFFER_PX, maxX: left + TILE_PX + BUFFER_PX, maxY: top + TILE_PX + BUFFER_PX }
    // The library wants its own point class; the data tile's corner is one, moved to this tile's.
    const origin = prepared.origin.clone()
    origin.x = left
    origin.y = top
    paint(context, coords.z, new Map([['', [prepared]]]), labels ?? null, rules, bounds, origin, false)
  }

  return {
    layer(L, layerOptions) {
      const drawn = new Map<HTMLElement, DrawnTile>()
      const px = Math.round(TILE_PX * Math.min(globalThis.devicePixelRatio || 1, 3))
      const scratch = document.createElement('canvas').getContext('2d')
      if (!scratch) throw new Error('This page has no canvas to draw the map on.')
      const labelers = new Labelers(scratch, labelRules(colour, options.language), LABELED_TILES, (changed) => {
        for (const tile of drawn.values()) {
          if (changed.has(`${tile.coords.x}:${tile.coords.y}:${tile.coords.z}`)) draw(tile, px, labelers.getIndex(tile.coords.z))
        }
      })
      const layer = new L.GridLayer({ ...layerOptions, tileSize: TILE_PX })
      const gone = new WeakSet<HTMLElement>()
      layer.on('tileunload', (event) => {
        const { tile } = event as unknown as { tile: HTMLElement }
        gone.add(tile)
        drawn.delete(tile)
      })
      ;(layer as unknown as { createTile: (coords: Zxy, done: (error?: Error, tile?: HTMLElement) => void) => HTMLElement }).createTile = ({ z, x, y }, done) => {
        const canvas = document.createElement('canvas')
        const coords = { z, x, y }
        view.getDisplayTile(coords).then((prepared) => {
          if (gone.has(canvas)) return
          const tile = { canvas, coords, prepared }
          labelers.add(z, new Map([['', [prepared]]]))
          drawn.set(canvas, tile)
          draw(tile, px, labelers.getIndex(z))
          done(undefined, canvas)
        }).catch((error: unknown) => done(error instanceof Error ? error : new Error(String(error)), canvas))
        return canvas
      }
      return layer
    },
    async picture(tile, px) {
      const canvas = document.createElement('canvas')
      draw({ canvas, coords: tile, prepared: await view.getDisplayTile(tile) }, px, null)
      return canvas
    },
  }
}
