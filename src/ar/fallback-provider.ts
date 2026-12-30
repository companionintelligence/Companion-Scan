/**
 * A web runtime with another behind it. Where the browser has an immersive AR session, the scanner starts WebXR
 * (./runtime-select.ts webRuntimeOrder), and 8th Wall takes over when that session does not start: the browser says it
 * can and then cannot (Chrome on a phone with no ARCore behind it), or it gives the page no camera picture to go with the
 * pose (./webxr.ts, `requireCameraImage`).
 *
 * Every call goes to the runtime that is running. The hand-over happens inside start(), as NativeARProvider's does
 * (./native.ts), so everything that took this provider before the session keeps it. The optional members of ARProvider are
 * read from the running runtime each time, and one it does not have reads as absent here too: the flows decide by presence.
 */
import type * as THREE from 'three'
import type { ARProvider, BurstFrameListener, CaptureRequest, HitBurst, HitResult, Pose, RawFrame, SceneCapability } from './provider.ts'
import type { AnchorCapability } from './anchors.ts'
import type { FrameDiscontinuityListener, TrackingDiagnostics } from './frame-epoch.ts'
import type { TrackingStatus } from './tracking-quality.ts'
import { reportedStartFailure, type PreflightVerdict } from './preflight.ts'
import { imagePointToViewportPoint, type ImageHitTestContract, type ViewSize } from '../spatial/resolver.ts'

/** A discontinuity listener attached to this provider, and how to take it off the runtime it is on. */
interface Subscription {
  listener: FrameDiscontinuityListener
  off: (() => void) | null
}

export class FallbackARProvider implements ARProvider, ImageHitTestContract {
  private current: ARProvider
  private readonly makeFallback: () => Promise<ARProvider>
  private handedOver = false
  /** Counts stop() calls: a stop while a start is under way means the page wants no session, and nothing takes over. */
  private stops = 0
  private verdictCallback: ((verdict: PreflightVerdict) => void) | null = null
  private readonly subscriptions = new Set<Subscription>()

  constructor(first: ARProvider, makeFallback: () => Promise<ARProvider>) {
    this.current = first
    this.makeFallback = makeFallback
  }

  /** The runtime every call goes to: the first one until its start fails, the one that took over after. */
  runtime(): ARProvider {
    return this.current
  }

  async start(canvas: HTMLCanvasElement): Promise<void> {
    const stops = this.stops
    try {
      await this.current.start(canvas)
    } catch (err) {
      // Stopped while it started: there is no session to stand in for.
      if (this.stops !== stops) return
      if (this.handedOver) throw err
      console.warn('[ar] the first AR runtime did not start; trying the other:', err instanceof Error ? err.message : String(err))
      try {
        const next = await this.makeFallback()
        if (this.stops !== stops) return
        this.handOver(next)
        await next.start(canvas)
      } catch (second) {
        console.warn('[ar] the other AR runtime did not start either:', second instanceof Error ? second.message : String(second))
        throw reportedStartFailure(err, second)
      }
    }
  }

  private handOver(next: ARProvider): void {
    for (const subscription of this.subscriptions) {
      subscription.off?.()
      subscription.off = null
    }
    this.current = next
    this.handedOver = true
    if (this.verdictCallback) next.onPreflightVerdict?.(this.verdictCallback)
    // Listeners were attached before this start (src/main.ts), and the runtime that took over is the one they have to hear.
    for (const subscription of this.subscriptions) subscription.off = next.onFrameDiscontinuity?.(subscription.listener) ?? null
  }

  stop(): void {
    this.stops++
    this.current.stop()
  }

  captureFrame(timeoutMs?: number, request?: CaptureRequest): Promise<RawFrame> {
    return this.current.captureFrame(timeoutMs, request)
  }

  hitTest(x: number, y: number): HitResult | null {
    return this.current.hitTest(x, y)
  }

  async hitTestAsync(x: number, y: number): Promise<HitResult | null> {
    return this.current.hitTestAsync ? this.current.hitTestAsync(x, y) : this.current.hitTest(x, y)
  }

  featurePoints(gridSize?: number): Array<{ x: number; y: number; z: number }> {
    return this.current.featurePoints(gridSize)
  }

  getPose(): Pose {
    return this.current.getPose()
  }

  isTracking(): boolean {
    return this.current.isTracking()
  }

  trackingStatus(): TrackingStatus {
    return this.current.trackingStatus()
  }

  getCameraFovY(): number {
    return this.current.getCameraFovY()
  }

  getCameraAspect(): number {
    return this.current.getCameraAspect()
  }

  getScene(): THREE.Scene | null {
    return this.current.getScene?.() ?? null
  }

  getPoseAgeMs() { return this.current.getPoseAgeMs?.() ?? null }

  getTrackingDiagnostics(): TrackingDiagnostics {
    return this.current.getTrackingDiagnostics
      ? this.current.getTrackingDiagnostics()
      : { status: this.current.trackingStatus(), poseJumps: 0, lastJumpM: 0 }
  }

  onPreflightVerdict(callback: (verdict: PreflightVerdict) => void): void {
    this.verdictCallback = callback
    this.current.onPreflightVerdict?.(callback)
  }

  onFrameDiscontinuity(listener: FrameDiscontinuityListener): () => void {
    const subscription: Subscription = { listener, off: this.current.onFrameDiscontinuity?.(listener) ?? null }
    this.subscriptions.add(subscription)
    return () => {
      this.subscriptions.delete(subscription)
      subscription.off?.()
      subscription.off = null
    }
  }

  get getFrameEpoch(): ARProvider['getFrameEpoch'] {
    const runtime = this.current
    const forwarded = runtime.getFrameEpoch
    return forwarded ? () => forwarded.call(runtime) : undefined
  }

  get captureKeyframe(): ARProvider['captureKeyframe'] {
    return this.current.captureKeyframe?.bind(this.current)
  }

  get onCameraFrame(): ARProvider['onCameraFrame'] {
    return this.current.onCameraFrame?.bind(this.current)
  }

  get hitTestBurstAsync(): ((x: number, y: number, windowMs: number, onFrame?: BurstFrameListener) => Promise<HitBurst>) | undefined {
    return this.current.hitTestBurstAsync?.bind(this.current)
  }

  get scaleKind(): ARProvider['scaleKind'] {
    return this.current.scaleKind?.bind(this.current)
  }

  get scaleReady(): ARProvider['scaleReady'] {
    return this.current.scaleReady?.bind(this.current)
  }

  get scaleMode(): ARProvider['scaleMode'] {
    return this.current.scaleMode?.bind(this.current)
  }

  get anchors(): AnchorCapability | undefined {
    return this.current.anchors
  }

  get sceneGraph(): SceneCapability | undefined {
    return this.current.sceneGraph
  }

  /** The running runtime's own mapping from a captured picture to a hit test, or the window cover-crop for one with none. */
  imagePointToHitTestPoint(
    x: number,
    y: number,
    imageSize: ViewSize | undefined,
    viewportSize: ViewSize | undefined,
  ): { x: number; y: number } {
    const runtime = this.current as ARProvider & Partial<ImageHitTestContract>
    return typeof runtime.imagePointToHitTestPoint === 'function'
      ? runtime.imagePointToHitTestPoint(x, y, imageSize, viewportSize)
      : imagePointToViewportPoint(x, y, imageSize, viewportSize)
  }
}
