import { WALK_ACCOUNT_BOUNDARY_KEY } from '../../shared/storage-keys.ts'
import { angleAdvice, readTrainedRoom, type TrainedRoom } from './trained-report.ts'

const el = (id: string) => document.getElementById('trained-' + id)!
const button = (id: string) => el(id) as HTMLButtonElement
type Stage = Awaited<ReturnType<typeof import('./trained-stage.ts').trainedStage>>

function describe(room: TrainedRoom) {
  const { quality: q, iterations, trainingFrames } = room
  const result = el('result')
  result.classList.toggle('caution', !q.passed)
  result.textContent = q.passed ? 'Report passed the image checks' : 'Needs another pass'
  const stats = el('stats')
  const line = (text: string) => {
    const row = document.createElement('div')
    row.textContent = text
    stats.append(row)
  }
  line(q.scored + ' of ' + q.attempted + ' withheld views scored')
  line(q.registered + ' camera positions recovered')
  if (q.psnr !== null && q.ssim !== null && q.coverage !== null) {
    line('Mean image coverage ' + (q.coverage * 100).toFixed(1) + '%')
    line('PSNR ' + q.psnr.toFixed(1) + ' dB · SSIM ' + q.ssim.toFixed(3))
  }
  const difficult = q.registered !== q.attempted || q.reasons.includes('geometry') || q.reasons.includes('duplicate')
  el('advice').textContent = q.passed
    ? 'Inspect reflective surfaces and edges from a second angle before relying on the appearance.'
    : difficult
      ? 'Keep a cabinet edge in view as you move sideways. Repeat the return pass from a second height.'
      : 'Try another angle with steady light. Keep the same lens and move slowly across the weakest area.'
  if (room.wideView || room.scenery) line(angleAdvice(room))
  const w = q.worst
  el('region').textContent = w
    ? 'Largest patch error in the scored images was ' + w.patchErrorPct.toFixed(1) +
      '% in view ' + w.sample + ', row ' + (w.row + 1) + ', column ' + (w.col + 1) + ' of a 4 × 4 grid, counting from the top left.'
    : 'No test image received a score.'
  el('run').textContent = q.count.toLocaleString() + ' splats · ' + trainingFrames + ' training photos · ' +
    iterations.toLocaleString() + ' iterations'
}

function marker() {
  try {
    return localStorage.getItem(WALK_ACCOUNT_BOUNDARY_KEY)
  } catch {
    return undefined
  }
}

export function installTrainedReview() {
  const intro = document.getElementById('intro')!
  const files = el('files') as HTMLInputElement
  const review = el('review')
  const progress = el('progress')
  const vr = button('vr')
  let generation = 0
  let stage: Stage | undefined
  let owner: ReturnType<typeof marker>
  let active = false
  function clear() {
    generation++
    if (active) intro.hidden = false
    active = false
    stage?.dispose()
    stage = undefined
    owner = undefined
    files.value = ''
    button('open').disabled = false
    button('reset').disabled = vr.hidden = review.hidden = true
    for (const id of ['result', 'advice', 'stats', 'region', 'run', 'progress', 'canvas', 'error']) {
      el(id).replaceChildren()
    }
  }
  function current(run: number) {
    if (generation !== run) return false
    if (owner === marker()) return true
    clear()
    return false
  }
  async function open(pair: File[]) {
    if (active || intro.hidden) return
    active = true
    owner = marker()
    const run = ++generation
    const valid = () => current(run)
    const fail = () => {
      if (!valid()) return
      stage?.dispose()
      stage = undefined
      button('reset').disabled = vr.hidden = true
      progress.textContent = '3D view unavailable. Try a smaller model or a device with WebGL 2.'
    }
    el('error').textContent = ''
    intro.hidden = true
    review.hidden = false
    review.focus()
    progress.textContent = 'Checking model and report…'
    let room: TrainedRoom
    try {
      room = await readTrainedRoom(pair)
    } catch {
      if (valid()) {
        clear()
        el('error').textContent = 'Cannot verify these files. Select room.ply and quality.json together from one run. Limit 500,000 splats and 128 MiB.'
        button('open').focus()
      }
      return
    }
    if (!valid()) return
    describe(room)
    progress.textContent = 'Loading trained splats…'
    try {
      const { trainedStage } = await import('./trained-stage.ts')
      if (!valid()) return
      const opened = await trainedStage(el('canvas'), room, valid, fail)
      if (!valid()) return opened.dispose()
      stage = opened
      await stage.ready
      if (!valid() || stage !== opened) return
      progress.textContent = ''
      button('reset').disabled = false
      void navigator.xr?.isSessionSupported('immersive-vr').then(ok => {
        if (ok && valid() && stage === opened) vr.hidden = vr.disabled = false
      }).catch(() => {})
    } catch {
      fail()
    }
  }
  button('open').disabled = false
  button('open').onclick = () => files.click()
  files.onchange = () => {
    const pair = Array.from(files.files ?? [])
    files.value = ''
    if (pair.length) void open(pair)
  }
  button('close').onclick = () => {
    clear()
    button('open').focus()
  }
  button('reset').onclick = () => stage?.reset()
  vr.onclick = async () => {
    const run = generation
    if (!stage || !current(run)) return
    vr.disabled = true
    try {
      await stage.enter()
    } catch {
      if (current(run)) progress.textContent = 'VR did not start. You can still review the room here.'
    } finally {
      if (current(run)) vr.disabled = false
    }
  }
  window.addEventListener('storage', e => {
    if (e.key === null || e.key === WALK_ACCOUNT_BOUNDARY_KEY) clear()
  })
  window.addEventListener('pagehide', clear)
}
