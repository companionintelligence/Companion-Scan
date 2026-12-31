import type { RawDepth } from '../ar/provider'
import type { CameraIntrinsics } from '../shared/camera-intrinsics.ts'
import { depthDimensionsOk } from '../shared/keyframe-depth.ts'
import type { FramePixel } from '../shared/frame-projection.ts'

/** Local to the walk. A small conservative foreground check, never sent as metadata. */
export interface CoverageDepth {
  width: number
  height: number
  farthest: Uint16Array
  /** One bit per cell. A foreground edge cannot confirm the surface behind it. */
  mixed: Uint8Array
  /** Only while aiming at a patch. Native grid coordinates, millimetres. */
  focus?: { key: string, width: number, height: number, x: number, y: number, mm: Uint16Array }
  lens: CameraIntrinsics
}

/** A registered native map must cover this exposure's field of view.
 * Compare normalized focal lengths and principal points so a resized JPEG
 * still agrees, while a crop or a different lens cannot certify coverage.
 * ARCore CPU photos are not registered to the GPU depth image. */
export function depthFitsPhoto(depth: RawDepth, lens: CameraIntrinsics): boolean {
  if (depth.registration !== 'color-frame' || depth.source === 'arcore') return false
  const raw = depth.intrinsics
  for (const l of [raw, lens]) {
    if (!l || !Number.isInteger(l.width) || !Number.isInteger(l.height) || l.width < 2 || l.height < 2 ||
        ![l.fx,l.fy,l.cx,l.cy].every(Number.isFinite) || l.fx <= 0 || l.fy <= 0 ||
        l.cx < 0 || l.cy < 0 || l.cx >= l.width || l.cy >= l.height) return false
  }
  return Math.abs(raw.width * lens.height / (raw.height * lens.width) - 1) <= .02 &&
    Math.abs(depth.width * lens.height / (depth.height * lens.width) - 1) <= .02 &&
    Math.abs(raw.fx * lens.width / raw.width - lens.fx) <= .5 &&
    Math.abs(raw.fy * lens.height / raw.height - lens.fy) <= .5 &&
    Math.abs(raw.cx * lens.width / raw.width - lens.cx) <= .5 &&
    Math.abs(raw.cy * lens.height / raw.height - lens.cy) <= .5
}

/** The depth lens is already resized to the uploaded photo. Ignore unregistered grids. */
export function coverageDepth(depth: RawDepth, lens: CameraIntrinsics, hit?: FramePixel & { key: string }): CoverageDepth | undefined {
  const { meters, width: w, height: h } = depth
  if (!depthDimensionsOk(w, h) || meters.length !== w*h || !depthFitsPhoto(depth, lens)) return
  // At most 2176 bytes plus 50 when guided. Check five pixels per cell. A hole
  // or a background sample means we cannot confidently call this cell blocked.
  const width = Math.min(32, Math.floor(w/3)), height = Math.min(32, Math.floor(h/3))
  if (width < 4 || height < 4) return
  const farthest = new Uint16Array(width*height)
  const mixed = new Uint8Array(Math.ceil(width*height/8))
  const dx = Math.max(1, Math.floor(w/width*.35)), dy = Math.max(1, Math.floor(h/height*.35))*w
  const offsets = [0,-dx,dx,-dy,dy]
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const index = Math.floor((y+.5)*h/height)*w + Math.floor((x+.5)*w/width)
    let max = 0, min = Infinity
    for (const offset of offsets) {
      const m = meters[index+offset]!
      if (!(m >= .12 && m <= 16)) { max = 0; break }
      max = Math.max(max,m)
      min = Math.min(min,m)
    }
    const cell = y*width+x
    farthest[cell] = Math.ceil(max*1000)
    if (max - min > Math.max(.08,.03*min)) mixed[cell >> 3] |= 1 << (cell & 7)
  }
  const grid: CoverageDepth = { width, height, farthest, mixed, lens: { ...lens } }
  if (hit) {
    const x = Math.floor(hit.u/lens.width*w), y = Math.floor(hit.v/lens.height*h)
    if (x>=2 && x<w-2 && y>=2 && y<h-2) {
      const mm = new Uint16Array(25)
      for (let b=-2; b<=2; b++) for (let a=-2; a<=2; a++) {
        const m = meters[(y+b)*w+x+a]!
        if (m>=.12 && m<=16) mm[(b+2)*5+a+2] = Math.round(m*1000)
      }
      grid.focus = {key:hit.key, x, y, width:w, height:h, mm}
    }
  }
  return grid
}

/** Only reject a view if the target and its neighbors are all well behind a foreground surface. */
export function blockedByDepth(grid: CoverageDepth, x: number, y: number, depthM: number): boolean {
  const i = Math.floor(x*grid.width), j = Math.floor(y*grid.height)
  if (i < 1 || j < 1 || i >= grid.width-1 || j >= grid.height-1 || !Number.isFinite(depthM)) return false
  const threshold = (depthM-Math.max(.15,.06*depthM))*1000
  for (let b=j-1; b<=j+1; b++) for (let a=i-1; a<=i+1; a++) {
    const mm = grid.farthest[b*grid.width+a]
    if (!mm || mm >= threshold) return false
  }
  return true
}
