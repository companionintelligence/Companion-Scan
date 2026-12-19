import { MASK_ENGINES } from '../shared/mask-engines.ts'

type Kind = typeof MASK_ENGINES[number]['kind']

const groups: Record<Kind, string> = {
  prompt: 'Custom labels',
  coco: 'Common objects · COCO',
  wildlife: 'Animal sightings',
}

/** Build the queue picker from the same allowlist as the job runner. The
 * server controls installation and the accelerator used by each model. */
export function bindMaskControls(root: HTMLElement) {
  const engine = root.querySelector<HTMLSelectElement>('#mask-engine')!
  const help = root.querySelector<HTMLElement>('#mask-model-help')!
  const prompt = root.querySelector<HTMLInputElement>('#grounded-sam2-prompt')!
  const promptLabel = root.querySelector<HTMLElement>('#mask-prompt-label')!
  const promptOption = root.querySelector<HTMLElement>('#mask-prompt-option')!
  const forward = root.querySelector<HTMLInputElement>('#mask-forward')!
  const forwardOption = root.querySelector<HTMLElement>('#mask-forward-option')!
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
  const drafts = new Map<Kind, string>()
  let current: Kind = 'prompt'
  function selectModel() {
    const model = MASK_ENGINES.find(m => m.id === engine.value)
    if (!model) return
    drafts.set(current, prompt.value)
    current = model.kind
    help.textContent = model.description
    prompt.value = drafts.get(current) ?? ''
    prompt.disabled = promptOption.hidden = current === 'wildlife'
    promptLabel.textContent = current === 'coco'
      ? 'Exact COCO labels, separated by commas'
      : 'Object names, separated by commas'
    prompt.placeholder = current === 'coco' ? 'Leave blank for all COCO classes' : 'Leave blank for common room objects'
    forwardOption.hidden = current !== 'prompt'
    syncBudget()
  }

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
