import type { ScreenRect } from '../pin-geometry.ts'

/** Classify the actual bands left by ARKit, ARCore or the web camera. The
 * provider owns camera fit, intrinsics and hit tests. Never resize its image. */
export function cameraBands(rect: ScreenRect, width: number, height: number) {
  const top = Math.max(0, rect.top)
  const left = Math.max(0, rect.left)
  const bottom = Math.max(0, height - rect.top - rect.height)
  const right = Math.max(0, width - rect.left - rect.width)
  const layout = rect.width <= 0 || rect.height <= 0 ? 'overlay'
    : Math.min(top, bottom) >= 100 ? 'rows'
      : Math.min(left, right) >= 108 ? 'sides' : 'overlay'
  return { top, left, bottom, right, layout }
}

/** A camera session can start full-screen and learn its aspect later. Read
 * layout on geometry changes only, also for a rotation that just moves the
 * picture. CSS updates never affect the observed canvas. */
export function followCamera(doc: Document, hud: HTMLElement, canvas = doc.getElementById?.('camerafeed')): () => void {
  const win = doc.defaultView
  if (!canvas || !win) return () => {}
  const update = () => {
    const rect = canvas.getBoundingClientRect()
    const bands = cameraBands(rect, win.innerWidth, win.innerHeight)
    hud.dataset.layout = bands.layout
    for (const side of ['top', 'bottom', 'left', 'right'] as const) {
      hud.style.setProperty('--feed-' + side, bands[side] + 'px')
    }
    hud.style.setProperty('--feed-width', rect.width + 'px')
    hud.style.setProperty('--feed-height', rect.height + 'px')
  }
  update()
  const observer = new ResizeObserver(update)
  observer.observe(canvas)
  win.addEventListener('resize', update)
  return () => {
    observer.disconnect()
    win.removeEventListener('resize', update)
  }
}
