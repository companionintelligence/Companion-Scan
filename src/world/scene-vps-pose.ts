/** Convert a single, verified Scan response into the current WebXR reference space. */
import { invertAffine } from './anchor-placement.ts'
import { isMatrix16, mat4Close, multiplyMat4 } from './mat4.ts'
import { checkPlacementMatrix } from './scan-placement.ts'

export interface SceneFixRequest {
  scanId: string
  scanToScene: number[]
  epoch: number
  requestId: string
  timestamps: number[]
}

interface ScanFix {
  outcome?: string
  frame?: string
  scanId?: string
  requestId?: string
  trackingToScan?: number[]
  trackingToScene?: number[]
  provenance?: {
    engine?: string
    epoch?: number
    scanToScene?: number[]
    frames?: { timestampMs?: number }[]
  }
}

export function sceneToTracking(fix: ScanFix | null, request: SceneFixRequest): number[] | null {
  const proof = fix?.provenance
  if (
    fix?.outcome !== 'accepted' ||
    fix.frame !== 'scan' ||
    fix.scanId !== request.scanId ||
    fix.requestId !== request.requestId ||
    proof?.engine !== 'rgbd-sift-pnp' ||
    proof.epoch !== request.epoch ||
    !Array.isArray(proof.frames) ||
    request.timestamps.length !== 2 ||
    proof.frames.length !== 2 ||
    !request.timestamps.every((time, i) => proof.frames?.[i]?.timestampMs === time) ||
    !isMatrix16(proof.scanToScene) ||
    !checkPlacementMatrix(request.scanToScene).ok ||
    !mat4Close(proof.scanToScene, request.scanToScene) ||
    !isMatrix16(fix.trackingToScan)
  )
    return null
  const rigid = checkPlacementMatrix(fix.trackingToScan)
  if (!rigid.ok || Math.abs(rigid.scale - 1) > 1e-6) return null
  const trackingToScene = multiplyMat4(request.scanToScene, fix.trackingToScan)
  if (
    fix.trackingToScene !== undefined &&
    (!isMatrix16(fix.trackingToScene) || !mat4Close(fix.trackingToScene, trackingToScene, 1e-6))
  )
    return null
  return checkPlacementMatrix(trackingToScene).ok ? invertAffine(trackingToScene) : null
}
