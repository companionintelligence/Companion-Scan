/**
 * AutoCapture — triggers captures automatically as the user moves the camera.
 *
 * Fires a capture whenever ALL three conditions are true:
 *   1. AutoCapture is enabled
 *   2. At least `minIntervalMs` have elapsed since the previous capture
 *   3. The camera has moved at least `minDistanceM` metres from where the
 *      previous capture was taken, or turned at least `minTurnDeg` degrees from
 *      the way it looked then (or this is the very first capture)
 *   4. No capture is already in flight
 *   5. Capturing is not held (`hold`): a held tick does nothing, and is not counted
 *
 * Motion is estimated from the SLAM provider's getPose(). If the provider has
 * not yet locked tracking, the distance check is skipped for the first capture.
 *
 * Usage:
 *   const auto = new AutoCapture(provider, onCapture)
 *   auto.start()
 *   // … toggle button …
 *   auto.stop()
 */

import type { ARProvider } from '../ar/provider'

export interface AutoCaptureOptions {
  /** Minimum time between automatic captures (default 2500 ms) */
  minIntervalMs?: number
  /** Minimum camera movement to trigger a new capture (default 0.35 m) */
  minDistanceM?: number
  /** Minimum turn of the view to trigger a new capture without moving, so turning on the spot counts (default 35°) */
  minTurnDeg?: number
  /** How often to poll for pose changes (default 400 ms) */
  pollIntervalMs?: number
  /** Maximum number of auto-captures per session (0 = unlimited, default 0) */
  maxCaptures?: number
  /**
   * Whether capturing is held (default: never). The re-anchor flow holds the scan while it asks what to do about a frame
   * shift (src/ar/reanchor-flow.ts), and the capture handler turns a capture away then. A tick that asks anyway would be
   * counted as a capture that was never taken, and would rewrite the status line each time it was turned away.
   */
  hold?: () => boolean
}

export type AutoCaptureCallback = () => Promise<void>

interface Vec { x: number; y: number; z: number }

const distance = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

/** The way a camera with orientation `q` looks: its -Z axis. */
function forwardOf(q: { x: number; y: number; z: number; w: number }): Vec {
  return { x: -2 * (q.x * q.z + q.w * q.y), y: -2 * (q.y * q.z - q.w * q.x), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) }
}

/** The angle between two unit directions, in degrees. */
function turnDeg(a: Vec, b: Vec): number {
  const dot = a.x * b.x + a.y * b.y + a.z * b.z
  return (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI
}

export interface AutoCaptureStatus {
  enabled: boolean
  captureCount: number
  inFlight: boolean
}

const DEFAULTS: Required<AutoCaptureOptions> = {
  minIntervalMs:   2500,
  minDistanceM:    0.35,
  minTurnDeg:      35,
  pollIntervalMs:  400,
  maxCaptures:     0,
  hold:            () => false,
}

export class AutoCapture {
  private _enabled = false
  private _inFlight = false
  private _captureCount = 0
  private _lastCaptureMs = 0
  /** Where the previous capture was taken from, and which way it looked. */
  private _lastView: { position: Vec; forward: Vec } | null = null
  private _pollHandle: ReturnType<typeof setInterval> | null = null
  private _opts: Required<AutoCaptureOptions>
  private readonly provider: ARProvider
  private readonly onCapture: AutoCaptureCallback

  /** Fires when a capture is triggered; used by the UI to update indicators */
  onStatusChange: ((s: AutoCaptureStatus) => void) | null = null

  /** Waits without turning off: no tick takes a photo while the person is tagging or choosing whether to stop. */
  paused = false

  /** Whether the page has too much waiting to take another photo (photos still to be identified). */
  busy: () => boolean = () => false

  // The two fields are declared above and set here, not as parameter properties, so a unit test can load this file
  // (Node's type stripping does not take parameter properties).
  constructor(provider: ARProvider, onCapture: AutoCaptureCallback, opts: AutoCaptureOptions = {}) {
    this.provider = provider
    this.onCapture = onCapture
    this._opts = { ...DEFAULTS, ...opts }
  }

  get enabled(): boolean { return this._enabled }
  get captureCount(): number { return this._captureCount }

  enable(): void {
    if (this._enabled) return
    this._enabled = true
    this._lastView = null
    this._lastCaptureMs = 0
    this._startPolling()
    this._emitStatus()
  }

  disable(): void {
    this._enabled = false
    this._stopPolling()
    this._emitStatus()
  }

  toggle(): void {
    this._enabled ? this.disable() : this.enable()
  }

  reset(): void {
    this._captureCount = 0
    this._lastView = null
    this._lastCaptureMs = 0
  }

  private _startPolling(): void {
    if (this._pollHandle !== null) return
    this._pollHandle = setInterval(() => this._tick(), this._opts.pollIntervalMs)
  }

  private _stopPolling(): void {
    if (this._pollHandle !== null) {
      clearInterval(this._pollHandle)
      this._pollHandle = null
    }
  }

  private async _tick(): Promise<void> {
    if (!this._enabled || this.paused || this._inFlight || this.busy() || this._opts.hold()) return

    const { maxCaptures, minIntervalMs, minDistanceM, minTurnDeg } = this._opts
    if (maxCaptures > 0 && this._captureCount >= maxCaptures) {
      this.disable()
      return
    }

    const now = performance.now()
    if (now - this._lastCaptureMs < minIntervalMs) return

    // SLAM not yet tracking — wait
    if (!this.provider.isTracking()) return
    const pose = this.provider.getPose()
    const view = { position: { ...pose.position }, forward: forwardOf(pose.rotation) }
    // Measured from the previous capture, not the previous tick: a slow walk adds up.
    const last = this._lastView
    if (last !== null && distance(view.position, last.position) < minDistanceM && turnDeg(view.forward, last.forward) < minTurnDeg) return

    this._lastView = view
    this._inFlight = true
    this._lastCaptureMs = now
    this._captureCount++
    this._emitStatus()

    try {
      await this.onCapture()
    } catch (e) {
      console.warn('[auto-capture] capture failed:', e)
      // Back-off: don't retry this tick
    } finally {
      this._inFlight = false
      this._emitStatus()
    }
  }

  private _emitStatus(): void {
    this.onStatusChange?.({
      enabled: this._enabled,
      captureCount: this._captureCount,
      inFlight: this._inFlight,
    })
  }
}
