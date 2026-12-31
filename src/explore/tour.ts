import { isCapacitorShell } from '../shared/api-base.ts'
import { MOST_SHARED_BYTES } from '../shared/save-file.ts'
import { DOWNLOAD_COPY } from '../ui/fp/share-copy.ts'
import { giveFile } from './give-file.ts'
import type { Space } from './model.ts'
import type { Scene } from './scene.ts'
import { frameAt, resolveTour, stopsFor, type Tour } from './tour-plan.ts'

// All rendering stays on the current device. The recorder receives only the
// preview canvas, never the screen, a microphone or a server credential.
export function openTour(scene: Scene, space: Space) {
  const panel = document.createElement('dialog')
  panel.id = 'tour'
  panel.setAttribute('aria-labelledby', 'tour-title')
  panel.innerHTML = `
    <div class="tour-row"><h2 id="tour-title">Room tour</h2><button id="tour-close">Close</button></div>
    <canvas width="1280" height="720" aria-label="Tour preview"></canvas>
    <div class="tour-row">
      <button id="tour-play">Play</button>
      <input type="range" min="0" max="1000" value="0" aria-label="Tour position">
      <output aria-live="off"></output>
    </div>
    <fieldset>
      <div class="tour-row">
        <label>Seconds <input id="tour-length" type="number" min="8" max="60" step="1"></label>
        <label>Tone <select id="tour-tone"><option>Original</option><option>Warm</option><option>Cool</option></select></label>
        <label><input id="tour-labels" type="checkbox"> Show labels</label>
        <button id="tour-undo">Undo</button>
      </div>
      <div class="tour-row"><select id="tour-pick" aria-label="Object to feature"></select><button id="tour-add">Add stop</button></div>
      <ol aria-label="Tour stops"></ol>
      <details><summary>Use a Companion plan</summary>
        <p>Ask for a tour with scene_brief for this walk. Paste the tour JSON below. Each category uses the first matching object. Check the stops before saving.</p>
        <textarea maxlength="4096" aria-label="Tour JSON" placeholder="Paste tour JSON"></textarea>
        <button id="tour-apply">Preview plan</button>
      </details>
    </fieldset>
    <div class="tour-row"><button id="tour-still">Save frame</button><button id="tour-video">Save video</button></div>
    <p role="status"></p>
    <p id="tour-note"></p>
  `
  const el = <T extends HTMLElement>(q: string) => panel.querySelector<T>(q)!
  const button = (id: string) => el<HTMLButtonElement>('#tour-' + id)
  const preview = el<HTMLCanvasElement>('canvas')
  const context = preview.getContext('2d')
  if (!context) return
  const ctx = context
  const slider = el<HTMLInputElement>('input[type=range]')
  const duration = el<HTMLInputElement>('#tour-length')
  const tone = el<HTMLSelectElement>('#tour-tone')
  const labels = el<HTMLInputElement>('#tour-labels')
  const pick = el<HTMLSelectElement>('#tour-pick')
  const status = el('p[role=status]')
  const list = el('ol')
  const field = el<HTMLFieldSetElement>('fieldset')
  const video = button('video')
  const play = button('play')
  // A phone app hands the file to its share sheet (../shared/save-file.ts).
  const phone = isCapacitorShell()
  const local = (phone ? 'You choose where the file goes.' : 'Saved files stay on this device.') + ' Check for personal details before sharing.'
  const options = stopsFor(space.anchors)
  const camera = scene.tourCamera()
  const history: Tour[] = []
  let tour: Tour = { seconds: 20, stops: [] }
  let position = 0
  let animation = 0
  let recorder: MediaRecorder | undefined
  let finished = false
  let disposed = false
  const mime = typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function' && typeof preview.captureStream === 'function'
    ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t))
    : undefined
  video.disabled = !mime
  el('#tour-note').textContent = (mime ? (mime.startsWith('video/mp4') ? 'MP4' : 'WebM') + ' · 720p · ' : 'Only individual frames can be saved in this browser. ') + local
  el('details').hidden = !space.source
  function draw() {
    const frame = frameAt(tour.stops, position)
    const stop = tour.stops[frame.active]
    const { canvas: image, point } = camera.frame(frame, tour.stops[0]?.anchor, tour.stops.length, stop?.anchor)
    ctx.fillStyle = '#081d23'
    ctx.fillRect(0, 0, preview.width, preview.height)
    ctx.drawImage(image, 0, 0)
    if (tone.selectedIndex) {
      ctx.fillStyle = tone.selectedIndex === 1 ? '#ff98301e' : '#418aff22'
      ctx.fillRect(0, 0, preview.width, preview.height)
    }
    if (labels.checked && stop && point && Math.abs(point.x) < .98 && Math.abs(point.y) < .96) {
      const x = (point.x + 1) * 640, y = (1 - point.y) * 360
      ctx.font = '600 28px system-ui'
      const width = Math.min(ctx.measureText(stop.title).width, 520) + 40
      const left = Math.max(16, Math.min(1264 - width, x - width / 2))
      const top = y > 130 ? y - 104 : y + 48
      ctx.strokeStyle = '#a6ffe0'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(left + width / 2, top + 28)
      ctx.stroke()
      ctx.fillStyle = '#072027f0'
      ctx.beginPath()
      ctx.arc(x, y, 9, 0, 2 * Math.PI)
      ctx.fill()
      ctx.stroke()
      ctx.beginPath()
      ctx.roundRect(left, top, width, 56, 14)
      ctx.fill()
      ctx.fillStyle = '#acffe3'
      ctx.fillText(stop.title, left + 20, top + 38, 520)
    }
    slider.value = String(Math.round(position * 1000))
    const time = (tour.seconds * position).toFixed(1) + ' / ' + tour.seconds + ' s'
    el('output').textContent = time
    slider.setAttribute('aria-valuetext', time)
    Array.from(list.children).forEach((line, i) => line.classList.toggle('active', i === frame.active))
  }
  function halt() {
    cancelAnimationFrame(animation)
    animation = 0
    play.textContent = 'Play'
  }
  function stopRecording(complete: boolean) {
    halt()
    finished = complete
    if (recorder?.state === 'recording') {
      video.disabled = true
      recorder.stop()
    }
  }
  function run() {
    if (position >= 1) position = 0
    const start = performance.now() - position * tour.seconds * 1000
    function tick(now: number) {
      position = Math.min(1, Math.max(0, (now - start) / (tour.seconds * 1000)))
      draw()
      if (position < 1) animation = requestAnimationFrame(tick)
      else if (recorder) stopRecording(true)
      else halt()
    }
    play.textContent = 'Pause'
    animation = requestAnimationFrame(tick)
  }
  function seek(p: number) { halt(); position = p; draw() }
  function edit(next: Tour, remember = true) {
    if (remember) {
      history.push(tour)
      if (history.length > 30) history.shift()
    }
    tour = next
    duration.value = String(tour.seconds)
    button('undo').disabled = !history.length
    pick.replaceChildren()
    options.forEach((s, i) => {
      if (!tour.stops.some(t => t.anchor === s.anchor)) pick.add(new Option(s.title, String(i)))
    })
    pick.disabled = button('add').disabled = !pick.length || tour.stops.length >= 6
    pick.parentElement!.hidden = !options.length
    list.replaceChildren()
    tour.stops.forEach((s, i) => {
      const line = document.createElement('li')
      const action = (title: string, fn: () => void, disabled = false) => {
        const b = document.createElement('button')
        b.textContent = title
        b.disabled = disabled
        b.onclick = fn
        line.append(b)
      }
      action((i + 1) + ' · ' + s.title, () => seek((i + .85) / (tour.stops.length + 1)))
      action('Earlier', () => {
        const stops = tour.stops.slice()
        stops.splice(i, 1)
        stops.splice(i - 1, 0, s)
        edit({ ...tour, stops })
      }, i === 0)
      action('Remove', () => edit({ ...tour, stops: tour.stops.filter(t => t !== s) }))
      list.append(line)
    })
    seek(0)
  }
  button('add').onclick = () => edit({ ...tour, stops: [...tour.stops, options[Number(pick.value)]] })
  button('undo').onclick = () => edit(history.pop()!, false)
  duration.onchange = () => {
    if (!duration.value || !duration.validity.valid) duration.value = String(tour.seconds)
    else edit({ ...tour, seconds: Number(duration.value) })
  }
  tone.onchange = labels.onchange = draw
  button('apply').onclick = () => {
    try {
      edit(resolveTour(el<HTMLTextAreaElement>('textarea').value, space))
      status.textContent = 'Plan loaded. Review each stop before saving.'
      el<HTMLDetailsElement>('details').open = false
    } catch (err) { status.textContent = (err as Error).message }
  }
  slider.oninput = () => seek(Number(slider.value) / 1000)
  play.onclick = () => animation ? halt() : run()
  function save(blob: Blob, extension: string) {
    status.textContent = DOWNLOAD_COPY.preparing
    return giveFile('room-tour.' + extension, blob, status, 'This video is too large to share here. Make the tour shorter.')
  }
  button('still').onclick = () => {
    halt()
    button('still').disabled = video.disabled = true
    preview.toBlob(async blob => {
      if (blob && !disposed) await save(blob, 'png')
      else status.textContent = 'Could not save this frame.'
      unlocked()
    })
  }
  function unlocked() {
    field.disabled = play.disabled = slider.disabled = button('still').disabled = false
    video.disabled = !mime
    video.textContent = 'Save video'
    recorder = undefined
  }
  video.onclick = () => {
    if (recorder) { stopRecording(false); return }
    if (!mime) return
    seek(0)
    let stream: MediaStream | undefined
    try {
      stream = preview.captureStream(24)
      // A minute at 5 Mbit/s is more than a phone app can share, so a long tour is recorded at less there, an eighth under it.
      const most = phone ? Math.floor(MOST_SHARED_BYTES * 7 / tour.seconds) : Infinity
      const record = recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.min(5000000, most) })
      const chunks: Blob[] = []
      record.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      record.onerror = () => { stopRecording(false) }
      record.onstop = async () => {
        stream?.getTracks().forEach(t => t.stop())
        if (finished && !disposed && chunks.length) await save(new Blob(chunks, { type: mime }), mime.startsWith('video/mp4') ? 'mp4' : 'webm')
        else status.textContent = 'Recording cancelled. No video saved.'
        unlocked()
      }
      finished = false
      record.start()
      field.disabled = play.disabled = slider.disabled = button('still').disabled = true
      video.textContent = 'Cancel video'
      status.textContent = 'Rendering on this device. Keep this tab visible.'
      run()
    } catch {
      stream?.getTracks().forEach(t => t.stop())
      unlocked()
      status.textContent = 'Video export unavailable. Try saving a frame.'
    }
  }
  function visibility() {
    if (document.hidden && animation) stopRecording(false)
  }
  function close() {
    if (disposed) return
    disposed = true
    stopRecording(false)
    document.removeEventListener('visibilitychange', visibility)
    panel.close()
    panel.remove()
    camera.close()
  }
  panel.oncancel = close
  button('close').onclick = close
  document.addEventListener('visibilitychange', visibility)
  document.body.append(panel)
  panel.showModal()
  edit(tour, false)
  return close
}
