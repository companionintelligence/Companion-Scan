import { passLabel, type PassPlan } from '../../capture/room-pass.ts'
import './room-pass.css'

/** Room-map detail. The camera itself needs only the count and one next step. */
export function roomPassPanel(doc: Document) {
  const panel = doc.createElement('section')
  panel.className = 'fp-room-pass'
  const title = doc.createElement('strong')
  const grid = doc.createElement('div')
  grid.setAttribute('role', 'img')
  const body = doc.createElement('div')
  const advice = doc.createElement('div')
  const caption = doc.createElement('div')
  body.append(title, advice)
  panel.append(grid, body, caption)
  let previous = ''
  function show(plan?: PassPlan) {
    panel.hidden = !plan
    if (!plan) {
      previous = ''
      title.textContent = advice.textContent = caption.textContent = ''
      grid.replaceChildren()
      grid.removeAttribute('aria-label')
      return
    }
    const { retained, cells } = plan
    const key = [retained, passLabel(plan), plan.advice, ...cells].join('|')
    if (previous === key) return
    previous = key
    title.textContent = passLabel(plan) + ' · ' + retained + ' retained'
    advice.textContent = plan.advice
    const labels = ['Missing', 'Partial', 'Repeated']
    grid.setAttribute('aria-label', 'Estimated photo angles from upper left. ' +
      cells.map(c => labels[c]).join(', '))
    grid.replaceChildren(...cells.map(c => {
      const tile = doc.createElement('span')
      tile.dataset.angles = String(c)
      tile.textContent = ['–', '·', '✓'][c]
      return tile
    }))
    caption.textContent = '✓ Repeated angles near your first view. Gaps can remain. Aim for 30 clear views, then 10 different return photos for testing.'
  }
  panel.hidden = true
  return { panel, show }
}
