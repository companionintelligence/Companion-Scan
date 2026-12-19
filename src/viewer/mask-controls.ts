import { MASK_ENGINES, isCocoEngine, ROOM_OBJECTS, ROOM_SURFACES } from '../shared/mask-engines.ts'

type Kind = typeof MASK_ENGINES[number]['kind']

const groups: Record<Kind, string> = {
  prompt: 'Custom labels',
  indoor: 'Room scan',
  coco: 'Common objects · COCO',
  wildlife: 'Animal sightings',
}

/** Show staging hints without treating a file check as proof that inference works. */
export function showMaskAvailability(root: HTMLElement, report: unknown) {
  const staged = (report as { maskModelFiles?: unknown } | null)?.maskModelFiles
  if (!Array.isArray(staged)) return // Older or unreachable server.
  for (const entry of root.querySelectorAll<HTMLOptionElement>('#mask-engine option')) {
    if (!isCocoEngine(entry.value)) continue
    const label = MASK_ENGINES.find(m => m.id === entry.value)!.label
    entry.textContent = staged.includes(entry.value) ? label : label + ' · Needs setup'
  }
}

export function bindMaskControls(root: HTMLElement) {
  const engine = root.querySelector<HTMLSelectElement>('#mask-engine')!
  const help = root.querySelector<HTMLElement>('#mask-model-help')!
  const prompt = root.querySelector<HTMLInputElement>('#grounded-sam2-prompt')!
  const promptLabel = root.querySelector<HTMLElement>('#mask-prompt-label')!
  const promptOption = root.querySelector<HTMLElement>('#mask-prompt-option')!
  const forward = root.querySelector<HTMLInputElement>('#mask-forward')!
  const forwardOption = root.querySelector<HTMLElement>('#mask-forward-option')!
  const filters = root.querySelector<HTMLElement>('#mask-filters')!
  const room = root.querySelector<HTMLButtonElement>('#mask-room')!
  const surfaces = root.querySelector<HTMLButtonElement>('#mask-surfaces')!
  const budget = root.querySelector<HTMLSelectElement>('#mask-budget')!
  const threshold = root.querySelector<HTMLSelectElement>('#mask-threshold')!
  const bioclip = root.querySelector<HTMLInputElement>('#mask-bioclip')!

  for (const [kind, label] of Object.entries(groups)) {
    const group = document.createElement('optgroup')
    group.label = label
    for (const model of MASK_ENGINES) {
      if (model.kind === kind) group.append(new Option(model.label, model.id))
    }
    if (group.childElementCount) engine.append(group)
  }

  // A free-form prompt such as "desk lamp" is not a valid COCO filter.
  // Preserve each draft when comparing models and never post a hidden one.
  // EoMT also accepts surface names like 'wall' that RF-DETR cannot filter on.
  const drafts = new Map<Kind | 'surface', string>()
  let key: Kind | 'surface' = 'prompt'
  let current: Kind = 'prompt'
  function selectModel() {
    const model = MASK_ENGINES.find(m => m.id === engine.value)
    if (!model) return
    drafts.set(key, prompt.value)
    key = model.id === 'eomt-small-coco' ? 'surface' : model.kind
    current = model.kind
    help.textContent = model.description
    prompt.value = drafts.get(key) ?? ''
    prompt.disabled = promptOption.hidden = current === 'wildlife' || current === 'indoor'
    promptLabel.textContent = key === 'surface' ? 'COCO labels or surfaces such as wall, floor, ceiling'
      : current === 'coco'
      ? 'Exact COCO labels, separated by commas'
      : 'Object names, separated by commas'
    prompt.placeholder = current === 'coco' ? 'Leave blank for all COCO classes' : 'Leave blank for common room objects'
    syncFilters()
    forwardOption.hidden = current !== 'prompt'
    syncBudget()
  }

  function syncFilters() {
    filters.hidden = current !== 'coco' || !!prompt.value.trim()
    surfaces.hidden = key !== 'surface'
  }
  function fill(labels: string) {
    prompt.value = labels
    syncFilters()
    prompt.focus()
  }
  room.onclick = () => fill(ROOM_OBJECTS)
  surfaces.onclick = () => fill(ROOM_SURFACES)
  prompt.addEventListener('input', syncFilters)

  let evenBudget = budget.value
  function syncBudget() {
    if (!budget.disabled) evenBudget = budget.value
    budget.disabled = current === 'prompt' && forward.checked
    budget.value = budget.disabled ? '16' : evenBudget
  }
  selectModel()
  engine.addEventListener('change', selectModel)
  forward.addEventListener('change', syncBudget)

  return () => ({
    engine: engine.value,
    bioclip: bioclip.checked,
    ...(!prompt.disabled && prompt.value.trim() ? { prompt: prompt.value.trim() } : {}),
    ...(current === 'prompt' && forward.checked ? { preferForward: true } : {}),
    ...(budget.value !== '8' ? { maxFrames: Number(budget.value) } : {}),
    ...(threshold.value !== '0.3' ? { threshold: Number(threshold.value) } : {}),
  })
}
