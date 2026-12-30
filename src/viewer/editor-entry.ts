import './guide/guide.css'
// A scoped review uses the editor viewport and guide, but must never start the
// ordinary project loader, auth, outbox or autosaves in the receiving tab.
const privateReview =
  location.hash.startsWith('#spatial-review') || new URLSearchParams(location.search).has('voiceReview')
const boot = privateReview ? import('./guide/review.ts').then((m) => m.openReview()) : import('./viewer.ts')
void boot.catch(() => {
  // Dynamic imports do not bubble a script load error to editor-start.js.
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  if (!privateReview && navigation?.type === 'navigate') return location.reload()
  const note = document.createElement('p')
  note.setAttribute('role', 'status')
  note.textContent = privateReview
    ? 'Could not open this review. Return to Memory and choose the visits again.'
    : 'The editor could not open.'
  const retry = document.createElement('button')
  retry.textContent = 'Try again'
  retry.className = 'ed-btn is-fill'
  retry.onclick = () => location.reload()
  document.body.replaceChildren(note, ...(privateReview ? [] : [retry]))
  document.body.classList.remove('is-opening')
})
