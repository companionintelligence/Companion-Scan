import { SLIM_REV, SLIM_ROOT } from '../inference/slimsam.ts'

/** A separate preview, never substituted for saved evidence or painted into the inference input. */
export async function offerLocalMask(container: HTMLElement, photo: ImageData, point: { x: number; y: number }, signal: AbortSignal) {
  // Native shells deliberately ship without ORT or the model files.
  if (import.meta.env?.VITE_DISABLE_PWA) return
  if (!crypto.subtle || typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') return
  try {
    const res = await fetch(SLIM_ROOT + 'ready.json', { mode: 'same-origin', redirect: 'error', signal })
    if (!res.ok || (await res.json()).revision !== SLIM_REV || signal.aborted) return
  } catch { return }
  const toggle = document.createElement('button')
  toggle.type = 'button'
  toggle.className = 'ed-btn is-line'
  toggle.textContent = 'Try local mask · 40 MB'
  toggle.setAttribute('aria-expanded', 'false')
  const area = document.createElement('div')
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  const canvas = document.createElement('canvas')
  canvas.width = photo.width
  canvas.height = photo.height
  canvas.style.cursor = 'crosshair'
  // Client coordinates below must map to the full image, with no letterbox.
  canvas.style.width = '100%'
  canvas.style.height = 'auto'
  canvas.style.maxHeight = 'none'
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Local mask preview. Tap the photo or move the target with arrow keys and press Enter.')
  const ctx = canvas.getContext('2d')!
  area.hidden = true
  area.append(status)
  container.append(toggle, area)

  let worker: Worker | undefined
  let gpu = 'gpu' in navigator
  let busy = false
  let timeout: ReturnType<typeof setTimeout>
  let pixels = photo
  let { x, y } = point
  function stop() {
    clearTimeout(timeout)
    worker?.terminate()
    worker = undefined
    busy = false
  }
  signal.addEventListener('abort', stop, { once: true })

  function paint() {
    ctx.putImageData(pixels, 0, 0)
    ctx.beginPath()
    ctx.arc(x * photo.width, y * photo.height, 6, 0, 2 * Math.PI)
    ctx.strokeStyle = '#052735'
    ctx.lineWidth = 5
    ctx.stroke()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 2
    ctx.stroke()
  }
  function fail() {
    stop()
    if (signal.aborted || area.hidden) return
    if (gpu) {
      gpu = false
      run()
    } else {
      status.textContent = 'Local mask unavailable. Your saved scan is unchanged.'
    }
  }
  function run() {
    if (import.meta.env?.VITE_DISABLE_PWA || busy || signal.aborted) return
    busy = true
    const start = performance.now()
    const first = !worker
    status.textContent = first ? 'Preparing SlimSAM on this device…' : 'Updating mask…'
    paint()
    try {
      const active = worker ??= new Worker(new URL('../inference/slimsam.worker.ts', import.meta.url), { type: 'module' })
      active.onerror = () => { if (worker === active) fail() }
      active.onmessage = ({ data }) => {
        if (signal.aborted || worker !== active) return
        if (data.failed || data.mask?.length !== photo.width * photo.height) return fail()
        clearTimeout(timeout)
        busy = false
        pixels = new ImageData(new Uint8ClampedArray(photo.data), photo.width, photo.height)
        const rgba = pixels.data
        for (let i = 0; i < data.mask.length; i++) {
          if (!data.mask[i]) continue
          rgba[i * 4] *= 0.45
          rgba[i * 4 + 1] = 136 + rgba[i * 4 + 1] * 0.45
          rgba[i * 4 + 2] = 110 + rgba[i * 4 + 2] * 0.45
        }
        paint()
        const elapsed = Math.round(performance.now() - start)
        status.textContent = (data.mask.some(Boolean) ? 'Preview only. ' : 'No mask here. ') +
          'Tap another point to try again. ' + (gpu ? 'WebGPU / WASM' : 'WASM') + ' · ' + elapsed + ' ms'
      }
      timeout = setTimeout(fail, 60000)
      active.postMessage({ x, y, gpu, ...(first ? { image: photo } : {}) })
    } catch { fail() }
  }
  canvas.onclick = e => {
    if (busy) return
    const rect = canvas.getBoundingClientRect()
    x = (e.clientX - rect.left) / rect.width
    y = (e.clientY - rect.top) / rect.height
    run()
  }
  canvas.onkeydown = e => {
    if (busy || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(e.key)) return
    e.preventDefault()
    if (!e.key.startsWith('Arrow')) return run()
    const step = e.shiftKey ? 0.1 : 0.02
    x = Math.max(0, Math.min(1, x + (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * step))
    y = Math.max(0, Math.min(1, y + (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')) * step))
    pixels = photo
    paint()
    status.textContent = 'Press Enter to preview this point.'
  }
  toggle.onclick = () => {
    area.hidden = !area.hidden
    toggle.setAttribute('aria-expanded', String(!area.hidden))
    toggle.textContent = area.hidden ? 'Try local mask · 40 MB' : 'Close local mask'
    if (area.hidden) {
      stop()
      canvas.remove()
    } else {
      area.append(canvas)
      run()
    }
  }
}
