/**
 * What a runtime that measures its camera says of a keyframe's picture, as it goes into the keyframe's `meta` and the
 * server's keyframes.jsonl line. Only the native iOS runtime sends it (ScanARPlugin.swift `exposure(of:)`). The lens
 * goes in the meta's `intrinsics` and the motion blur in `motionBlurPx`, beside it (src/capture/keyframes.ts).
 */
export interface KeyframeExposure {
  /** Exposure time, seconds. */
  durationS: number
  /** Sensor ISO. */
  iso?: number
  /** The exposure offset ARKit applied, EV. */
  offsetEv?: number
  /** Whether exposure was locked (at the shutter the lock chose) rather than automatic. */
  locked?: boolean
  whiteBalanceLocked?: boolean
}
