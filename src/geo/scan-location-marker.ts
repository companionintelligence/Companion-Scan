/**
 * How the phone's history map draws one scan (G28, `initDrawerGeoMap` in src/main.ts), from what GET /scan-locations answers
 * (server/world/scan_locations.ts).
 *
 *  - An arrow along the scan's heading when it has one. Solid for a heading read from the scan's placement in a world, which is
 *    from true north and is what a person corrected on the map; hollow for the phone's compass when the scan was exported.
 *    The map's north is true north, so a heading from magnetic north is turned to true before it is drawn, with the
 *    declination at the scan's place on the day it was captured (`arrowTurnDeg`, WMM2025 in src/world/declination.ts).
 *  - A dot, as before, when there is no heading, and when a magnetic one cannot be turned: the model has no declination
 *    there and then (NOAA's blackout zone near a magnetic pole, a date outside its years).
 *  - The popup's first line is what it always was, the address or else the file name (src/main.ts writes it). Under it go the
 *    scan's name, and the heading with its north and where it is from (G31): a heading is never shown without saying whether it
 *    is true or magnetic.
 *
 * The marker's markup holds numbers, fixed colours and the classes of public/styles/app.css only (no inline style). The popup's lines are text, for text nodes: a scan's name and
 * address are whatever a person typed. Pure but for the clock, which is read only for an entry with no capture time: no DOM,
 * no Leaflet.
 */
import { bearingWithNorth, type NorthReference } from './compass-heading.ts'
import { declinationForGeoPose, trueBearingDeg } from '../world/declination.ts'
import { normaliseBearingDeg } from '../world/geo.ts'

/** One entry of GET /scan-locations, as far as the map reads it (`ScanLocation` in server/world/scan_locations.ts). */
export interface ScanLocationEntry {
  filename: string
  lat: number
  lng: number
  bearing: number | null
  /** The north `bearing` counts from. Absent from a server that predates it, whose bearing is the phone's magnetic compass. */
  bearingReference?: NorthReference | null
  /** `'world'`: read from the scan's placement in a world. `'capture'`, or absent: the phone's fix when it exported. */
  source?: 'world' | 'capture'
  /** What placed it in that world (`ScanEarthPoseSource`), for a `'world'` entry. */
  placedBy?: string | null
  address: string | null
  scanName?: string | null
  /** When the scan was captured, an ISO time (the sidecar's): the day a magnetic heading is turned to true for. */
  capturedAt?: string | null
}

export interface ScanMarkerLook {
  /** The icon's markup: numbers and fixed colours only, nothing of the entry's text. */
  html: string
  /** The icon's width and height, px. It is anchored at its centre. */
  size: number
  /** What the marker is called, for a screen reader and the tooltip: the name, and the heading with its north. */
  title: string
  /**
   * The popup's lines under its first ({@link popupFirstLine}, the address or the file name, as the popup always began), as text:
   * the scan's name when it has one that is not that line, and the heading line when there is a heading.
   */
  lines: string[]
}

/** The popup's first line, as it always was: the address, else the file name. src/main.ts writes it, in bold, before {@link ScanMarkerLook.lines}. */
export function popupFirstLine(entry: Pick<ScanLocationEntry, 'address' | 'filename'>): string {
  return entry.address ?? entry.filename
}

const COLOUR = '#ef7070'
const ARROW_SIZE = 22

/** Where a heading read from a world row comes from, in words. */
const PLACED_BY_WORDS: Record<string, string> = {
  'earth-anchor': 'as placed on the map',
  georeference: 'from the Place\'s location',
  'gps-compass': 'from its phone fix and compass',
  'hand-placed': 'as moved by hand in the Place',
}

/**
 * The north an entry's heading counts from: the one it names; with none, true for a heading read from a world row (a placement
 * on the map) and magnetic for a capture fix (the phone's compass, as every server before G31 sent it).
 */
function northOf(entry: ScanLocationEntry): NorthReference {
  if (entry.bearingReference === 'true' || entry.bearingReference === 'magnetic') return entry.bearingReference
  return entry.source === 'world' ? 'true' : 'magnetic'
}

/** The heading line of the popup: the heading with its north, and what it was read from. */
export function headingLine(entry: ScanLocationEntry): string | null {
  if (typeof entry.bearing !== 'number' || !Number.isFinite(entry.bearing)) return null
  if (entry.source === 'world') {
    const from = PLACED_BY_WORDS[entry.placedBy ?? ''] ?? 'as placed in the Place'
    return `Faces ${bearingWithNorth(entry.bearing, northOf(entry))}, ${from}`
  }
  return `Compass when captured: ${bearingWithNorth(entry.bearing, northOf(entry))}`
}

/**
 * Which way the arrow points on the map, degrees clockwise from the map's north, which is true north: a heading from true north as
 * it is, and one from magnetic north plus the declination at the scan's place on the day it was captured (`now` for an entry with
 * no capture time: the declination drifts by about a tenth of a degree a year). Null with no heading, and for a magnetic one the
 * model gives no declination for (`declinationForGeoPose`: a place it cannot use, NOAA's blackout zone, a date outside its years):
 * an arrow drawn without it would point off by an angle nobody knows.
 */
export function arrowTurnDeg(entry: ScanLocationEntry, now: Date = new Date()): number | null {
  const bearing = entry.bearing
  if (typeof bearing !== 'number' || !Number.isFinite(bearing)) return null
  if (northOf(entry) === 'true') return normaliseBearingDeg(bearing)
  const captured = typeof entry.capturedAt === 'string' ? new Date(entry.capturedAt) : null
  const day = captured && Number.isFinite(captured.getTime()) ? captured : now
  return trueBearingDeg(bearing, declinationForGeoPose({ lat: entry.lat, lng: entry.lng, altitudeM: null, bearing: null, accuracyM: null }, day))
}

export function scanLocationMarker(entry: ScanLocationEntry, now: Date = new Date()): ScanMarkerLook {
  const name = entry.scanName ?? entry.address ?? entry.filename
  const lines: string[] = []
  if (entry.scanName && entry.scanName !== popupFirstLine(entry)) lines.push(entry.scanName)
  const heading = headingLine(entry)
  if (heading) lines.push(heading)
  const title = heading ? `${name}. ${heading}` : name
  const turned = heading === null ? null : arrowTurnDeg(entry, now)
  if (turned === null) {
    return {
      html: '<div class="scan-geo-marker-scan"></div>',
      size: 8,
      title,
      lines,
    }
  }
  const turn = Number(turned.toFixed(1))
  const solid = entry.source === 'world'
  // An arrow pointing up (north) before the turn: tip at the top, a notch at the tail. White under the colour so it shows on
  // any basemap, or on none.
  const path = 'M11 2 L17 19 L11 15 L5 19 Z'
  const fill = solid ? COLOUR : 'rgba(239,112,112,0.18)'
  return {
    // Turned by an SVG transform about the arrow's middle, an attribute rather than a style.
    html: `<svg class="scan-geo-marker-arrow" viewBox="0 0 22 22" width="${ARROW_SIZE}" height="${ARROW_SIZE}" aria-hidden="true">`
      + `<g transform="rotate(${turn} 11 11)">`
      + `<path d="${path}" fill="none" stroke="#fff" stroke-width="3.5" stroke-linejoin="round"/>`
      + `<path d="${path}" fill="${fill}" stroke="${COLOUR}" stroke-width="1.5" stroke-linejoin="round"/>`
      + '</g></svg>',
    size: ARROW_SIZE,
    title,
    lines,
  }
}
