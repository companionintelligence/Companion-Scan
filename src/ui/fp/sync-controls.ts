import type { ARProvider } from '../../ar/provider.ts'
import type { mountPhoneSync } from '../phone-sync.ts'
import { h, iconEl } from './dom.ts'
import { mountFloorGuide } from './floor-guide.ts'

/** During an ordinary room walk use the same ring + button as the initial
 * calibration. The crosshair for free-position Add a thing stays separate. */
export function mountSyncControls(
  doc: Document, hud: HTMLElement, provider: ARProvider, flow: ReturnType<typeof mountPhoneSync>,
) {
  const guide = mountFloorGuide(doc, hud, provider)
  const primary = h(doc, 'span', 'fp-sync-title')
  const secondary = h(doc, 'span', 'fp-sync-caption')
  const shortcut = h(doc, 'button', 'fp-sync-shortcut is-glass', { type: 'button' }, [
    iconEl(doc, 'map-pin', 20), h(doc, 'span', 'fp-sync-message', {}, [primary, secondary]),
  ])
  shortcut.hidden = true
  shortcut.addEventListener('click', flow.arm)
  hud.querySelector('.fp-cam-dock')!.insertBefore(shortcut, hud.querySelector('#capture-btn'))
  const place = h(doc, 'button', 'fp-btn is-primary is-camera fp-sync-place', { type: 'button' })
  place.hidden = true
  hud.querySelector('.fp-cam-well')!.append(place)
  place.addEventListener('click', () => {
    const preview = flow.preview()
    if (preview?.aiming && guide.draw(preview)?.signal === 'ready') void flow.place()
  })

  let previous = ''
  let verifyAt = 0
  let check = false
  function draw(offered: boolean) {
    if (!offered || !provider.sceneGraph || !provider.floorView || hud.hidden || hud.classList.contains('is-loading')) {
      if (!shortcut.hidden) shortcut.hidden = true
      if (!place.hidden) place.hidden = true
      hud.classList.remove('is-syncing')
      guide.draw(null)
      return
    }
    const preview = flow.preview()
    const aiming = !!preview?.aiming
    const now = performance.now()
    if (aiming || !preview) verifyAt = 0
    else if (now > verifyAt) {
      check = flow.needsCheck()
      verifyAt = now + 200
    }
    const target = guide.draw(!aiming && check ? null : preview, !aiming)
    hud.classList.toggle('is-syncing', aiming)
    if (shortcut.hidden !== aiming) shortcut.hidden = aiming
    if (place.hidden === aiming) place.hidden = !aiming
    const status = aiming ? (preview.first ? 'second' : 'first') : flow.placed() ? (check ? 'check' : 'set') : flow.lost ? 'lost' : 'unset'
    const disabled = target?.signal !== 'ready'
    if (aiming && place.disabled !== disabled) place.disabled = disabled
    if (previous === status) return
    previous = status
    shortcut.dataset.status = status
    if (aiming) {
      place.textContent = preview.first ? 'Set direction' : 'Place point'
    } else {
      primary.textContent = status === 'check' ? 'Check sync point' : status === 'set' ? 'Sync point set' : status === 'lost' ? 'Reset sync point' : 'Set sync point'
      secondary.textContent = status === 'check' ? 'Floor changed · Tap to replace' : status === 'set' ? 'Tap to replace' : status === 'lost' ? 'Tracking changed' : 'Use the same two spots on your headset.'
    }
    if (status === 'set' || status === 'second') doc.defaultView?.navigator?.vibrate?.(18)
  }
  return { draw }
}
