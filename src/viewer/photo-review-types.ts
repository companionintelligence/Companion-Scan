/** An image-space draft, kept separate from the approved camera track. */
export interface PhotoCamera {
  mode: 'rotation' | 'pose' | 'unresolved'
  reason: string
  inliers: number
  heldOut: number
  errorPx: number | null
  rotation: number[][] | null
  translation: number[] | null
}
export interface PhotoView {
  frame: string
  photo: string
  render: string
  width: number
  height: number
  camera: PhotoCamera
  /** Camera to scan, +Y up and -Z forward. A pure pan does not locate the centre. */
  recovered?: {
    seedFrameId: string
    poseSource?: string
    epoch: number
    rotation: number[]
    position: number[] | null
    lens: number[]
  }
}
export interface PhotoIssue {
  frame: string
  targetId: string | null
  label: string
  box: [number, number, number, number]
  kind: 'alignment' | 'surface' | 'coverage'
  score: number
  views: number
  detail: string
  suggestion?: string
  dx: number
  dy: number
}
export interface PhotoReport {
  scanId?: string
  revision: string
  views: PhotoView[]
  issues: PhotoIssue[]
}
