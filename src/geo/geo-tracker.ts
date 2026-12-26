/**
 * GeoTracker records GPS location and compass bearing for the current scan session,
 * and asks once whether the Scan server may look up a scan's street address.
 *
 * Features:
 *   - Watches Geolocation API for continuous position updates
 *   - Samples DeviceOrientationEvent for the compass bearing, from magnetic north: where the back camera
 *     points on Android, the platform's own heading on iOS (see ./compass-heading.ts). In the iOS shell,
 *     Core Location's heading from true north takes its place while it is valid (noteNativeHeading, G31)
 *   - Caches the most-recent fix in memory and in sessionStorage
 *   - Looks up no address itself: it asks whether the Scan server may (./geocode-consent.ts). The
 *     answer goes with the upload (`addressAnswer`) and the server names the scan (server/gis/scan_address.ts)
 *   - Exposes `snapshot()` for all consumers to grab the current geo context
 *
 * Usage:
 *   const geo = new GeoTracker()
 *   await geo.start()            // the first fix, or null on a refusal; waits while the platform is silent (see start())
 *   const fix = geo.snapshot()   // { lat, lng, accuracy, bearing, address, ... }
 */
import { GEO_FIX_SESSION_KEY } from '../shared/storage-keys.ts'
import {
  bearingReferenceOf,
  compassReadingFromEvent,
  compassReadingFromNativeHeading,
  pairCompassWithPose,
  rawOrientationOf,
  type CompassReading,
  type CompassRule,
  type CompassSample,
  type NativeHeadingSample,
  type NorthReference,
  type PairedCompass,
} from './compass-heading.ts'
import type { Quat } from '../world/types.ts'
import { declinationForGeoPose, trueBearingDeg } from '../world/declination.ts'
import { pageGeocodeConsent, type AddressLookup, type GeocodeConsent } from './geocode-consent.ts'

export interface GeoFix {
  /** WGS-84 latitude */
  lat: number
  /** WGS-84 longitude */
  lng: number
  /** Horizontal accuracy in metres */
  accuracy: number
  /**
   * Altitude in metres as the platform reports it (null if unavailable). The datum is not the same everywhere:
   * w3c/geolocation issue 210 records Safari returning height above mean sea level and Chrome on Android the
   * WGS-84 ellipsoid value, so no datum can be assumed.
   */
  altitudeM: number | null
  /**
   * Compass bearing in degrees (0-360), clockwise from MAGNETIC north on the web: no declination is applied, so it
   * is not a bearing from true north. In the iOS shell it is from TRUE north while Core Location has one (G31), and
   * {@link GeoFix.bearingReference} says which north every bearing counts from. Null when this page has no valid
   * reading: none yet, or the last one was flagged invalid by the platform. On Android it is where the back camera
   * points (the top edge of the phone when the camera points more than 60 degrees up or down); which axis an
   * iPhone's heading follows is not established. `GeoTracker.compassReading` says which axis and which north, for
   * every reading from the page's own events.
   */
  bearing: number | null
  /**
   * The north {@link GeoFix.bearing} counts from (G31): `'magnetic'` or `'true'`, and null when there is no bearing.
   * Absent on a fix written before the field existed, whose bearing is magnetic: read it with `bearingReferenceOf`
   * (./compass-heading.ts).
   */
  bearingReference?: NorthReference | null
  /** ISO timestamp of the position fix */
  fixedAt: string
  /** A short street address. The phone no longer fills it (wave 32): the Scan server names the scan */
  address: string | null
  /** The full address string, also no longer filled on the phone */
  displayAddress: string | null
  /** Component parts of the address */
  addressComponents: AddressComponents | null
}

export interface AddressComponents {
  houseNumber?: string
  road?: string
  suburb?: string
  city?: string
  state?: string
  postcode?: string
  country?: string
  countryCode?: string
}

/** One position as GeoTracker reads it: the fields of a `GeolocationPosition` it uses. */
export interface Position {
  coords: { latitude: number; longitude: number; accuracy: number; altitude: number | null }
  /** When it was taken, ms since the epoch. */
  timestamp: number
}

/**
 * Where positions come from: the web's geolocation, or Core Location in the iOS app (./native-position.ts). `watch`
 * returns what stops it. An error carries the web's GeolocationPositionError `code` (1 denied, 2 unavailable, 3 timed
 * out), as both sources give it; the iOS app's own failure to start has none.
 */
export interface PositionSource {
  watch(onPosition: (position: Position) => void, onError: (error: { message: string; code?: number }) => void): () => void
}

/** The web's geolocation, or null on a page without one. */
function webPositions(): PositionSource | null {
  if (!('geolocation' in navigator)) return null
  return {
    watch(onPosition, onError) {
      const id = navigator.geolocation.watchPosition(onPosition, onError, { enableHighAccuracy: true, maximumAge: 5_000, timeout: 15_000 })
      return () => navigator.geolocation.clearWatch(id)
    },
  }
}

/**
 * F117, what leaves the device about an address: nothing. Since wave 32 (ticket 0003) the phone looks up no address. It
 * asks the person once whether the Scan server may look one up (./geocode-consent.ts), only when the server's
 * capability report names a lookup (`addressLookup`). The answer goes with each scan as `geoAddressLookup`. The
 * server names the scan after upload (server/gis/scan_address.ts), sending the position rounded to four decimals.
 * Until then the phone sent its position to six decimals to nominatim.openstreetmap.org itself.
 */
const SESSION_KEY   = GEO_FIX_SESSION_KEY
/**
 * How long a Core Location heading stands in for the page's own compass, ms, after it was handed over
 * (noteNativeHeading). The shell is asked once a second (./native-heading.ts), and answers with its latest heading
 * every time, so a heading older than this means the asking has stopped, and the page's own compass is used again.
 * Adopted, not measured (ADR 0005 rule 5).
 */
export const NATIVE_HEADING_MAX_AGE_MS = 3_000
/**
 * How long after a walk ends the fix it left in this tab still places a new place, ms (see `GeoTracker.placeFix`). Every
 * walk ends with the page reloaded, so a place made on Home after a walk has only that fix. A walk reads its position in
 * its first minute and may go on far longer, so this counts from the walk's end: past it the phone may have moved since.
 * The place is then made with no position, as it is with no fix at all.
 */
export const PLACE_FIX_MAX_AGE_MS = 10 * 60_000

/** The cell a position falls in: four decimal places, about 11 m of latitude. An address restored from before wave 32 holds only inside its own. */
function cellKey(lat: number, lng: number): string {
  return `${lat.toFixed(4)},${lng.toFixed(4)}`
}

/**
 * What one orientation event says about the compass, as a bearing only: the heading of
 * {@link compassReadingFromEvent} in degrees (0-360, clockwise, from magnetic north), `null` when the event
 * says the compass cannot be trusted right now, or `undefined` when it says nothing about it (a
 * relative-alpha event, which counts from an arbitrary direction fixed at page load).
 *
 * How each platform's event becomes a heading, which axis of the phone it follows, and why none of it is a
 * bearing from true north, is written in ./compass-heading.ts. The compass spin test on a phone
 * (`?debug=pose`, see `compassSpinTerms()` in src/world/geo.ts) is where the heading is checked against the
 * AR session's own camera. `rule` is the one the page runs under (`?compass=alpha` selects the earlier
 * `360 - alpha`); the default is the camera's bearing.
 */
export function compassBearingFromEvent(e: DeviceOrientationEvent, rule?: CompassRule): number | null | undefined {
  const reading = compassReadingFromEvent(e, rule)
  return reading === undefined || reading === null ? reading : reading.headingDeg
}

/**
 * GeolocationPositionError.TIMEOUT. In the Android app's WebView the `timeout` of watchPosition runs from the call, so it
 * also runs while Android's own location prompt is up. A person who took 15 s to answer it got a timeout first. The
 * Place picker then said "Location unavailable" until it was reopened, although the fix came a moment later. The watch
 * outlives the error.
 */
const GEO_TIMEOUT = 3

/**
 * A bearing from the page's own compass, which is from magnetic north, in the north `fix`'s bearing counts from: what the
 * HUD's frame-heading needle is drawn with beside the device needle (`setFrameHeadingNeedle` in src/main.ts, G31). A
 * calibration's frame heading is measured with the page's compass (`pairedCompass`), while the device needle follows the
 * fix, whose bearing is Core Location's in the iOS shell and from true north whenever Core Location can give one. Where the
 * fix's bearing is from true north the magnetic bearing is turned to true with the declination at the fix on `date`
 * (WMM2025, src/world/declination.ts); otherwise it stays magnetic, as the fix's bearing is. It stays magnetic too where the
 * model has no declination there and then (NOAA's blackout zone near a magnetic pole, a date outside its years): the one
 * case in which the two needles count from different norths, and `north` says so.
 */
export function inFixNorth(
  magneticDeg: number,
  fix: Pick<GeoFix, 'lat' | 'lng' | 'bearing' | 'bearingReference'> | null,
  date: Date,
): { deg: number, north: NorthReference } {
  if (!fix || bearingReferenceOf(fix) !== 'true') return { deg: magneticDeg, north: 'magnetic' }
  const declination = declinationForGeoPose({ lat: fix.lat, lng: fix.lng, altitudeM: null, bearing: null, accuracyM: null }, date)
  const deg = trueBearingDeg(magneticDeg, declination)
  return deg === null ? { deg: magneticDeg, north: 'magnetic' } : { deg, north: 'true' }
}

/**
 * The address answer as an export writes it (src/export/gltf.ts `geoAddressLookup`): the field when this device has
 * answered for the server's lookup, nothing when it has not been asked or the server has no lookup.
 */
export function addressAnswer(tracker: Pick<GeoTracker, 'addressLookupAnswer'>): { geoAddressLookup?: boolean } {
  const answer = tracker.addressLookupAnswer()
  return answer === null ? {} : { geoAddressLookup: answer }
}

export class GeoTracker {
  /** Which rule turns an Android event into a heading: the camera's bearing by default, `360 - alpha` under `?compass=alpha`. */
  private readonly _compassRule: CompassRule
  private _fix: GeoFix | null = null
  /** The reading the compass has now: null until one is taken, and again when the platform flags one invalid. */
  private _compass: CompassReading | null = null
  /** The last event that said anything about the compass, and what was made of it. */
  private _sample: CompassSample | null = null
  /** Positions other than the web's: Core Location in the iOS app. */
  private readonly _positions: PositionSource | undefined
  private _watchGeneration = 0
  private _stopWatch: (() => void) | null = null
  /** Core Location's last valid heading in the iOS shell, and when it was handed over (on `_now`'s clock). */
  private _native: { reading: CompassReading, atMs: number } | null = null
  private readonly _now: () => number
  private _orientationBound = false
  /** The orientation handler while it is attached to the window, so `stop()` can take it off again (FN-050). */
  private _orientationHandler: EventListener | null = null
  /** Whether this device lets the Scan server look up a scan's address (./geocode-consent.ts). */
  private readonly _geocodeConsent: GeocodeConsent
  /** Where the server's lookups go, from its capability report. Null when it has none: then nothing is asked. */
  private _addressLookup: AddressLookup | null
  /** The answer given on this page: storage that cannot keep it (a private window) must not mean asking again. */
  private _geocodeAnswer: boolean | null = null
  /** The question while it is on screen, so the fixes that arrive meanwhile wait for one answer. */
  private _geocodeAsking: Promise<boolean> | null = null
  private _onUpdate: ((fix: GeoFix) => void) | null = null
  private _onPosition: ((fix: GeoFix, takenAtMs: number) => void) | null = null

  /**
   * `geocodeConsent` is where the address question is answered: by default this page's (localStorage for the answer, a
   * card on the document for the question). `addressLookup` is the server's, as its capability report says; the scanner
   * sets it with {@link setAddressLookup} once the report is read. `positions` replaces the web's geolocation.
   */
  constructor(options: {
    compassRule?: CompassRule
    geocodeConsent?: GeocodeConsent
    addressLookup?: AddressLookup | null
    positions?: PositionSource
    now?: () => number
  } = {}) {
    this._compassRule = options.compassRule ?? 'attitude'
    this._geocodeConsent = options.geocodeConsent ?? pageGeocodeConsent()
    this._addressLookup = options.addressLookup ?? null
    this._positions = options.positions
    this._now = options.now ?? (() => Date.now())
  }

  /** Callback invoked whenever the fix updates (position, bearing, or address) */
  set onUpdate(fn: (fix: GeoFix) => void) { this._onUpdate = fn }

  /**
   * Callback invoked for each new POSITION the platform delivers, with the time it was taken (`GeolocationPosition.timestamp`, ms since
   * the epoch), and for nothing else: a compass event or an address lookup updates the fix but is no new position. A session
   * samples these (src/geo/session-seed.ts).
   */
  set onPosition(fn: (fix: GeoFix, takenAtMs: number) => void) { this._onPosition = fn }

  get fix(): GeoFix | null { return this._fix }

  /**
   * The compass bearing in degrees, or null when this page has no reading it can
   * trust: none yet, or the platform flagged its last one invalid.
   *
   * Independent of the GPS fix: a phone with a magnetometer and no fix has a
   * bearing, and the calibration needs one indoors, which is where fixes are
   * worst. `snapshot()` is null without a fix, so reading the bearing through it
   * lost the compass whenever GPS did.
   *
   * **No age limit.** A reading is not dropped for being old. Chromium sends an
   * orientation event only when an angle has moved 0.1° or more from the last one
   * it sent (`DeviceOrientationEventPump`, `kOrientationThreshold`), so a phone
   * resting on a surface or a tripod goes silent and its last reading is still the
   * right one: a 2 s limit made the compass vanish while the tester stood still,
   * which is how the spin test is run. The one stale source there was, the bearing
   * restored from an earlier page load, is dropped in `start()`. Hiding the page
   * is not a source: nothing reads the bearing while the page is hidden, and
   * Chromium stops the sensor with the page and sends its first reading again
   * when the page is shown (`PlatformEventController::PageVisibilityChanged`,
   * `DeviceOrientationEventPump::ShouldFireEvent`).
   *
   * A measurement of the compass itself (`?debug=probe`, src/capture/probe-log.ts) needs the sensor and not
   * the fix rule above, which is why this getter exists.
   *
   * Degrees clockwise from magnetic north. {@link compassReading} says which axis of the phone it is the
   * bearing of.
   */
  get compassBearing(): number | null { return this._compass?.headingDeg ?? null }

  /**
   * The reading behind {@link compassBearing}, or null when there is none: the heading with the north it
   * counts from (`northReference`, always `'magnetic'` today), the axis of the phone it follows, where it came
   * from and how uncertain it is (`sigmaDeg`: an iPhone's is never below 25 degrees until a device has been
   * measured). Same lifetime as the bearing: replaced by every event that says something about the compass,
   * and cleared by one that flags it invalid.
   */
  get compassReading(): CompassReading | null { return this._compass }

  /**
   * The last orientation event that said something about the compass, with what was made of it: the raw
   * `alpha`, `beta`, `gamma`, `absolute`, `webkitCompassHeading` and `webkitCompassAccuracy` as the browser
   * delivered them, and the reading taken from them (null when the sample was refused). Null until the first
   * such event. A relative-alpha event is not one, so on Android this is the last ABSOLUTE event and not
   * whichever of the two streams spoke last.
   *
   * The device test of the compass (`?debug=probe`, DX3 in docs/testing/DEVICE_TESTING.md) logs it at each tap,
   * so the candidates for an iPhone's axis can be worked out afterwards from the very values the heading came
   * from.
   */
  get lastCompassSample(): CompassSample | null { return this._sample }

  /**
   * The compass bearing in the form the calibration needs: the bearing the camera's forward direction has, to
   * which the camera's forward yaw in the AR session is added to give the bearing of the session's +Z axis.
   * `cameraRotation` is the AR camera's pose rotation (camera to session), read at the same instant. Null when
   * there is no compass reading, or when the reading is the top edge's and cannot be paired with this pose
   * (see `pairCompassWithPose` in ./compass-heading.ts: a camera that points within about 17 degrees of
   * straight up or down has no bearing to pair). Same lifetime as {@link compassBearing}, and as little
   * dependent on the GPS fix.
   *
   * On Android with the camera within 60 degrees of level this is {@link compassBearing}. Past that
   * `compassBearing` is the top edge's, which is no bearing of the camera, and this is the camera's, derived
   * from it. `via` says which.
   */
  pairedCompass(cameraRotation: Quat): PairedCompass | null { return pairCompassWithPose(this._sample, cameraRotation) }

  /**
   * Core Location's heading in the iOS shell, as ./native-heading.ts hands it over (G31): from true north when Core Location
   * has worked the declination out, else from magnetic north. Null takes it away (the shell has none, or it is not valid),
   * and so does a sample `compassReadingFromNativeHeading` refuses. While one is fresh ({@link NATIVE_HEADING_MAX_AGE_MS})
   * it is the fix's bearing ({@link heading}); the compass pairing and the session seed keep to the page's own magnetic
   * readings, so the two norths are never mixed in one figure.
   */
  noteNativeHeading(sample: NativeHeadingSample | null): void {
    const reading = compassReadingFromNativeHeading(sample)
    this._native = reading ? { reading, atMs: this._now() } : null
    this._refreshBearing()
  }

  /** Core Location's heading while it is fresh ({@link noteNativeHeading}), else null. */
  get nativeHeading(): CompassReading | null {
    const native = this._native
    if (!native || this._now() - native.atMs > NATIVE_HEADING_MAX_AGE_MS) return null
    return native.reading
  }

  /**
   * The bearing a fix carries, with the north it counts from (G31): Core Location's while it is fresh, which is from true
   * north whenever Core Location can give one, else the page's own compass, from magnetic north. Null with neither.
   */
  get heading(): { bearingDeg: number, reference: NorthReference } | null {
    const reading = this.nativeHeading ?? this._compass
    return reading ? { bearingDeg: reading.headingDeg, reference: reading.northReference } : null
  }

  /**
   * Start GPS watching and orientation listening.
   * Resolves when the platform first answers: with the fix, or with null when it reports an error. A permission
   * prompt waits as long as the person does, so no timer of this page runs against it. A fix this tab already
   * holds is the exception: it stands in after 8 s of silence. A timeout is not an answer: the watch goes on, and
   * its first fix is (see GEO_TIMEOUT).
   * If geolocation is unavailable, resolves immediately with null.
   */
  async start({ restore = true, until = Infinity } = {}): Promise<GeoFix | null> {
    this.stopPositions()
    const run = this._watchGeneration
    // A scan does not inherit the previous walk's coordinates. Resuming keeps this walk's in-memory fix.
    try {
      const cached = restore ? sessionStorage.getItem(SESSION_KEY) : null
      // The restored address stays on the fix. The first new fix decides whether it still belongs (see _applyPosition).
      // The restored bearing does not: it is what the compass read in an earlier page load, and only a sample taken
      // in this one says where the phone points now.
      const restored = cached ? JSON.parse(cached) as GeoFix | null : null
      if (restored) this._fix = { ...restored, bearing: null, bearingReference: null }
    } catch { /* ignore */ }

    this.startOrientation()

    return new Promise<GeoFix | null>((resolve) => {
      const positions = this._positions ?? webPositions()
      if (!positions) {
        console.warn('[geo] Geolocation API not available')
        resolve(null)
        return
      }

      let fallback: ReturnType<typeof setTimeout> | undefined
      let resolved = false
      const answer = (fix: GeoFix | null) => {
        if (!resolved) {
          clearTimeout(fallback)
          resolved = true
          resolve(fix)
        }
      }
      const held = this._fix

      const stop = positions.watch(
        (pos) => {
          if (run !== this._watchGeneration || Date.now() >= until) return
          const fix = this._applyPosition(pos)
          answer(fix)
          // The address question, once, if the server has a lookup to ask about. Not awaited: the fix is already out.
          void this._askAboutAddresses()
        },
        (err) => {
          if (run !== this._watchGeneration) return
          if (err.code === GEO_TIMEOUT) {
            console.warn('[geo] Geolocation timed out, still watching:', err.message)
            return
          }
          console.warn('[geo] Geolocation error:', err.message)
          answer(null)
        },
      )

      // Only a fix held from before can be given while the platform is silent. Without one, "no fix" here would
      // be this page's guess, and the caller draws it once.
      if (held && !resolved) fallback = setTimeout(() => answer(this._fix), 8_000)
      this._stopWatch = () => {
        answer(null)
        stop()
      }
    })
  }

  /** The fix window can close while the camera still needs magnetic bearings for calibration. */
  stopPositions(): void {
    this._watchGeneration++
    const stop = this._stopWatch
    this._stopWatch = null
    stop?.()
  }

  /** Stop watching GPS and orientation. A later `start()` listens again. */
  stop(): void {
    this.stopPositions()
    // The orientation listeners go too (FN-050): they used to stay on the window after a stop, reading the sensor for
    // nobody, and a second start() could not add them again.
    if (this._orientationHandler) {
      window.removeEventListener('deviceorientationabsolute', this._orientationHandler)
      window.removeEventListener('deviceorientation', this._orientationHandler)
      this._orientationHandler = null
    }
    this._orientationBound = false
    this._sample = null
    this._compass = null
    this._native = null
  }

  /**
   * Return a snapshot of the current fix, or null if no fix yet.
   * Always returns the most-recently received value.
   */
  snapshot(): GeoFix | null {
    if (!this._fix) return null
    if (!this._orientationBound) return { ...this._fix }
    const heading = this.heading
    return { ...this._fix, bearing: heading?.bearingDeg ?? null, bearingReference: heading?.reference ?? null }
  }

  /**
   * Where a new place is made: this page's fix, or else the one this tab's last walk kept in sessionStorage, while that
   * walk ended at most {@link PLACE_FIX_MAX_AGE_MS} ago. A walk ends with the page reloaded and nothing watches the
   * position on Home, so without the kept fix a place made right after a walk had none. `walkEndedAt` is when this tab's
   * last walk ended, epoch ms (WALK_ENDED_SESSION_KEY). An end from before the fix was read or after now is not that
   * walk's. The limit then counts from the fix itself. The kept fix's bearing is left out, as start() leaves it out: it
   * is where the phone pointed in an earlier page load.
   */
  placeFix(walkEndedAt = 0): GeoFix | null {
    const own = this.snapshot()
    if (own) return own
    try {
      const cached = sessionStorage.getItem(SESSION_KEY)
      const kept = cached ? JSON.parse(cached) as GeoFix | null : null
      if (!kept || !Number.isFinite(kept.lat) || !Number.isFinite(kept.lng)) return null
      const now = this._now()
      const fixedAt = Date.parse(kept.fixedAt)
      if (!(fixedAt <= now)) return null
      const since = walkEndedAt >= fixedAt && walkEndedAt <= now ? walkEndedAt : fixedAt
      if (now - since > PLACE_FIX_MAX_AGE_MS) return null
      return { ...kept, bearing: null, bearingReference: null }
    } catch {
      return null
    }
  }

  /**
   * Called as a walk ends, with when the walk before it in this tab ended (epoch ms, WALK_ENDED_SESSION_KEY). A fix
   * this tab kept from before then is an earlier walk's, so this walk found no position. It is dropped: placeFix would
   * otherwise count it from this walk's end and make a new place where the earlier walk was. A fix this walk read is
   * kept, also one read before a reload in the middle of the walk.
   */
  forgetEarlierWalkFix(previousWalkEndedAt: number): void {
    try {
      const cached = sessionStorage.getItem(SESSION_KEY)
      const kept = cached ? JSON.parse(cached) as GeoFix | null : null
      if (kept && Date.parse(kept.fixedAt) < previousWalkEndedAt) sessionStorage.removeItem(SESSION_KEY)
    } catch { /* placeFix can't read it either */ }
  }

  // ── Private ──────────────────────────────────────────────────────────────────

  private _applyPosition(pos: Position): GeoFix {
    const lat = pos.coords.latitude
    const lng = pos.coords.longitude
    // The previous address carries over only while the position stays in the cell it was looked up for.
    const prev = this._fix !== null && cellKey(this._fix.lat, this._fix.lng) === cellKey(lat, lng) ? this._fix : null
    const heading = this.heading
    const fix: GeoFix = {
      lat,
      lng,
      accuracy:          pos.coords.accuracy,
      altitudeM:         pos.coords.altitude,
      bearing:           heading?.bearingDeg ?? null,
      bearingReference:  heading?.reference ?? null,
      fixedAt:           new Date(pos.timestamp).toISOString(),
      address:           prev?.address ?? null,
      displayAddress:    prev?.displayAddress ?? null,
      addressComponents: prev?.addressComponents ?? null,
    }
    this._fix = fix
    this._persist()
    this._onUpdate?.(fix)
    this._onPosition?.(fix, pos.timestamp)
    return fix
  }

  startOrientation(): void {
    if (this._orientationBound) return
    this._orientationBound = true

    const handler = (e: DeviceOrientationEvent) => {
      const reading = compassReadingFromEvent(e, this._compassRule)
      if (reading !== undefined) {
        this._compass = reading
        this._sample = { raw: rawOrientationOf(e), reading }
      }
      this._refreshBearing()
    }

    this._orientationHandler = handler as EventListener
    window.addEventListener('deviceorientationabsolute', this._orientationHandler, { passive: true })
    window.addEventListener('deviceorientation', this._orientationHandler, { passive: true })
  }

  /** Puts the bearing of {@link heading} on the current fix, with its north, and says so. */
  private _refreshBearing(): void {
    if (!this._fix || !this._orientationBound) return
    const heading = this.heading
    this._fix.bearing = heading?.bearingDeg ?? null
    this._fix.bearingReference = heading?.reference ?? null
    this._onUpdate?.(this._fix)
  }

  /**
   * Where the Scan server's address lookups go, from its capability report, or null when it has none. A different route
   * is a different question: an answer given on this page for the old one is not carried over. With a walk under way the
   * question is asked now.
   */
  setAddressLookup(lookup: AddressLookup | null): void {
    // The same route read again keeps the one held, so a question that is up still keeps its answer for it.
    if (lookup?.via === this._addressLookup?.via && lookup?.provider === this._addressLookup?.provider) return
    this._addressLookup = lookup
    this._geocodeAnswer = null
    if (this._fix) void this._askAboutAddresses()
  }

  /**
   * This device's answer for the server's lookup, for an export to send as `geoAddressLookup`: true or false once it has
   * been given, null when the server has no lookup or the person has not been asked.
   */
  addressLookupAnswer(): boolean | null {
    return this._addressLookup ? this._knownGeocodeAnswer(this._addressLookup) : null
  }

  /** This device's saved answer for `lookup`, else this page's. Null: not asked. */
  private _knownGeocodeAnswer(lookup: AddressLookup): boolean | null {
    const saved = this._geocodeConsent.answer(lookup)
    return saved !== null ? saved : this._geocodeAnswer
  }

  /**
   * Asks the person whether the server may look up addresses, once: every fix that arrives while the question is up waits
   * for the same answer. Nothing is asked when the server has no lookup or the answer is known. A question that fails is a
   * no for this page.
   */
  private _askAboutAddresses(): Promise<boolean | null> {
    const lookup = this._addressLookup
    if (!lookup) return Promise.resolve(null)
    const known = this._knownGeocodeAnswer(lookup)
    if (known !== null) return Promise.resolve(known)
    this._geocodeAsking ??= Promise.resolve()
      .then(() => this._geocodeConsent.ask(lookup))
      .then((yes) => yes === true, () => false)
      .then((yes) => {
        // An answer for a route the server has since left belongs to that route, not to this page's next question.
        if (this._addressLookup === lookup) this._geocodeAnswer = yes
        this._geocodeAsking = null
        // A changed destination may be waiting on this card. Recheck the current route while the walk has a fix.
        if (this._addressLookup !== lookup && this._fix) void this._askAboutAddresses()
        return yes
      })
    return this._geocodeAsking
  }

  private _persist(): void {
    try {
      if (this._fix) sessionStorage.setItem(SESSION_KEY, JSON.stringify(this._fix))
    } catch { /* quota exceeded */ }
  }
}
