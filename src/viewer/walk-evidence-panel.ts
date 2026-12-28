import { NANODET_OBJECT_LABELS, ROOM_OBJECT_LABELS } from '../shared/quest-frame-tags.ts'
import { photoEvidence } from './walk-evidence.ts'
import type { Frame } from './walk-model.ts'

/** Selecting a question and moving its cutoff use only this open walk. No
 * free text, storage, new inference, editor mutation or requests for answers. */
export function evidencePanel(
  panel: HTMLDetailsElement,
  frames: Frame[],
  current: () => boolean,
  open: (frame: Frame, valid: () => boolean) => Promise<void>,
) {
  const answer = photoEvidence(frames)
  panel.innerHTML = `
    <summary>Find photo evidence</summary>
    <label>Find photos of
      <select aria-label="Object to find" autocomplete="off"><option value="">Choose an object…</option></select>
    </label>
    <label class="wr-whole"><input type="checkbox" autocomplete="off"> Check the whole walk</label>
    <p role="status"></p>
    <div class="wr-sources"></div>
    <small>Checked on this device using saved tags. Opening a photo reads it from your Scan server.</small>`
  const select = panel.querySelector('select')!
  const whole = panel.querySelector('input')!
  const status = panel.querySelector('p')!
  const links = panel.querySelector<HTMLElement>('.wr-sources')!
  for (const label of [...NANODET_OBJECT_LABELS, ...ROOM_OBJECT_LABELS].sort((a, b) => a.localeCompare(b)))
    select.add(new Option(label, label))

  let here = frames[0], revision = 0, request = 0
  function render() {
    const mine = ++revision
    links.replaceChildren()
    status.textContent = ''
    if (!panel.open || !current()) return
    const through = whole.checked ? frames[frames.length - 1] : here
    const scope = whole.checked ? 'Whole walk' : 'Through photo ' + (through.index + 1)
    if (!select.value) {
      status.textContent = scope + ' · Look for two clear tags in one tracking segment.'
      return
    }
    const { state, photos } = answer(select.value, through)
    const messages = {
      none: 'No matching tags. The object could still be there.',
      unavailable: 'Reopen this walk to check its tags.',
      single: 'Possible match. A second photo in the same tracking segment is needed.',
      uncertain: 'The matching tags are uncertain or lack tracking.',
      supported: photos.length + ' photos tagged “' + select.value + '”. They may show different objects.',
    }
    status.textContent = scope + ' · ' + messages[state]
    const size = 6
    let offset = Math.floor(Math.max(0, photos.findIndex(f => f === here)) / size) * size
    function page() {
      links.replaceChildren()
      const button = (name: string, run: () => void) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.textContent = name
        b.onclick = run
        links.append(b)
        return b
      }
      if (offset > 0) button('Earlier matches', () => { offset -= size; page() })
      for (const frame of photos.slice(offset, offset + size)) {
        const valid = () => mine === revision && panel.open && !panel.hidden && current()
        const b = button('Photo ' + (frame.index + 1), () => {
          if (!valid()) return
          const clicked = ++request
          const active = () => clicked === request && valid()
          status.textContent = 'Checking saved photo…'
          void open(frame, active).catch(() => {
            if (active()) status.textContent = 'Could not verify this photo. Reopen the walk or try again.'
          })
        })
        if (frame === here) b.setAttribute('aria-current', 'true')
      }
      if (offset + size < photos.length) button('More matches', () => { offset += size; page() })
    }
    page()
  }
  select.onchange = whole.onchange = panel.ontoggle = render
  return {
    show(frame: Frame) {
      here = frame
      panel.hidden = false
      render()
    },
    reset() {
      panel.open = false
      panel.hidden = true
      select.value = ''
      whole.checked = false
      render()
    },
  }
}
