import './guide/guide.css'
// A scoped review uses the editor viewport and guide, but must never start the
// ordinary project loader, auth, outbox or autosaves in the receiving tab.
const privateReview =
  location.hash.startsWith('#spatial-review') || new URLSearchParams(location.search).has('voiceReview')
const boot = privateReview ? import('./guide/review.ts').then((m) => m.openReview()) : import('./viewer.ts')
void boot.catch(() => {
  // A browser without WebGL: the page already says why the editor can't open (showNoWebGl), and loading again won't help.
  if (document.querySelector('#viewer-placeholder.is-failed:not(.is-hidden)')) return
  // Dynamic imports do not bubble a script load error to editor-start.js.
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  if (!privateReview && navigation?.type === 'navigate') return location.reload()
  const retry = document.createElement('button')
  retry.textContent = 'Try again'
  retry.className = 'ed-btn is-fill'
  retry.onclick = () => location.reload()
  // The page is still as it was first painted: said where editor-start.js says it when this file cannot load.
  const opening = document.getElementById('loading-overlay')
  const status = document.getElementById('loading-text')
  if (!privateReview && status?.textContent === '' && opening?.getClientRects().length) {
    status.textContent = 'The editor could not open.'
    opening.querySelector('.spinner')?.remove()
    status.after(retry)
    return
  }
  // A review, or an editor that stopped after it had begun to draw. The words take the page.
  const note = document.createElement('p')
  note.setAttribute('role', 'status')
  note.textContent = privateReview
    ? 'Could not open this review. Return to Memory and choose the visits again.'
    : 'The editor could not open.'
  document.body.replaceChildren(note, ...(privateReview ? [] : [retry]))
  document.body.classList.remove('is-opening')
})
