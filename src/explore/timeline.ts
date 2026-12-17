import type { Tracking } from '../shared/object-tracks.ts'
import type { Scene } from './scene.ts'
import type { Anchor } from './model.ts'

const panel = document.getElementById('timeline') as HTMLDetailsElement
const seconds = (ms: number) => (ms / 1000).toFixed(2) + ' s'
export interface TimelineState {
  open?: boolean
  track?: string
  index?: number
  isolate?: boolean
}

export function timeline(
  scene: Scene,
  data: Tracking,
  state: TimelineState,
  anchors: Anchor[],
  choose: (item: Anchor) => void,
) {
  const { tracks, candidates } = data
  const summary = document.createElement('summary')
  const body = document.createElement('div')
  const caption = document.createElement('small')
  panel.hidden = false
  panel.replaceChildren(summary, body, caption)
  const titles = {
    off: 'Object tracking was off for this scan.',
    unavailable: 'Tracking was unavailable on this server.',
    failed: 'Tracking failed. Rebuild the room to retry.',
    'no-prompts': 'No objects were available to track.',
    completed: 'No verified 3D paths were saved.',
  }
  summary.textContent = tracks.length
    ? 'Object motion · ' + tracks.length + (tracks.length === 1 ? ' track' : ' tracks')
    : candidates.length
      ? 'Object motion · ' + candidates.length + (candidates.length === 1 ? ' suggestion' : ' suggestions')
      : 'Object motion · ' +
        (data.status === 'completed' || data.status === 'no-prompts' ? 'No tracks' : data.status)
  const picker = document.createElement('select')
  const time = document.createElement('output')
  const isolate = document.createElement('button')
  const slider = document.createElement('input')
  const play = document.createElement('button')
  let timer = 0
  if (!tracks.length) {
    caption.textContent =
      titles[data.status] +
      (candidates.length ? ' Image suggestions only. Movement has not been verified.' : '') +
      (data.note ? ' ' + data.note : '')
    if (candidates.length) {
      picker.setAttribute('aria-label', 'Image suggestion')
      for (const [i, candidate] of candidates.entries()) {
        picker.add(
          new Option(
            candidate.label + ' · Frame ' + candidate.frame + ' · ' + seconds(candidate.timeMs),
            String(i),
          ),
        )
      }
      const find = document.createElement('button')
      find.textContent = 'Locate object'
      picker.onchange = () => {
        const item = anchors.find((a) => a.id === candidates[picker.selectedIndex]?.objectId)
        find.hidden = !item
        find.onclick = () => {
          if (item) choose(item)
        }
      }
      picker.dispatchEvent(new Event('change'))
      body.append(picker, find)
    }
  } else {
    caption.textContent =
      'WildTrack3D · The mint box shows a saved observation. Gold traces the path between observations.'
    picker.setAttribute('aria-label', 'Tracked object')
    for (const [i, track] of tracks.entries()) {
      picker.add(new Option(i + 1 + '. ' + track.label + ' · ' + track.motion, track.id))
    }
    if (state.track && tracks.some((t) => t.id === state.track)) picker.value = state.track
    const current = () => tracks[picker.selectedIndex]
    slider.setAttribute('aria-label', 'Observation')
    slider.type = 'range'
    slider.min = '0'
    isolate.textContent = 'Isolate'
    function paint(index: number) {
      const track = current()
      const last = track.observations.length - 1
      index = Math.min(index, last)
      const o = track.observations[index]
      state.track = track.id
      state.index = index
      slider.max = String(last)
      slider.value = String(index)
      play.disabled = slider.disabled = !last
      isolate.setAttribute('aria-pressed', String(!!state.isolate))
      time.textContent =
        seconds(o.timeMs) + ' · Frame ' + o.frame + ' · ' + Math.round(o.score * 100) + '% confidence'
      slider.setAttribute('aria-valuetext', time.textContent)
      if (panel.open) scene.track(track, index, state.isolate)
    }
    function pause() {
      window.clearTimeout(timer)
      timer = 0
      play.textContent = 'Play'
    }
    function advance(i: number) {
      paint(i)
      const frames = current().observations
      if (!frames[i + 1]) return pause()
      timer = window.setTimeout(() => advance(i + 1), Math.max(40, frames[i + 1].timeMs - frames[i].timeMs))
    }
    play.textContent = 'Play'
    play.onclick = () => {
      if (timer) return pause()
      play.textContent = 'Pause'
      advance(slider.value === slider.max ? 0 : Number(slider.value))
    }
    picker.onchange = () => {
      pause()
      paint(0)
    }
    slider.oninput = () => {
      pause()
      paint(Number(slider.value))
    }
    isolate.onclick = () => {
      state.isolate = !state.isolate
      paint(Number(slider.value))
    }
    body.append(picker, play, slider, isolate, time)
    paint(state.index ?? 0)
  }
  function toggle() {
    state.open = panel.open
    if (!tracks.length) return
    if (panel.open) scene.track(tracks[picker.selectedIndex], Number(slider.value), state.isolate)
    else {
      window.clearTimeout(timer)
      timer = 0
      play.textContent = 'Play'
      scene.track()
    }
  }
  panel.ontoggle = toggle
  panel.open = !!state.open
  toggle()
  return () => {
    window.clearTimeout(timer)
    panel.ontoggle = null
    panel.hidden = true
    panel.open = false
    panel.replaceChildren()
  }
}
