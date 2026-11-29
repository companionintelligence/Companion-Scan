/**
 * A camera's pinhole in the pixels of one image. Declared here, with no imports, so that the fiducial code (which
 * re-exports it, src/ar/fiducial/types.ts, and states the pixel convention) and the keyframe depth format, which the
 * server reads too, share one type. The Docker image copies src/shared/ and not src/ar/. A projection matrix is read
 * into one by `intrinsicsFromProjection` and checked by `intrinsicsProblem`, both in src/ar/fiducial/tag-pose.ts.
 */

/** Pinhole intrinsics in image pixels: x right, y down, origin at the top-left corner. No lens distortion is modelled. */
export interface CameraIntrinsics {
  fx: number
  fy: number
  cx: number
  cy: number
  /** Size of the image these are for, in pixels. */
  width: number
  height: number
}
