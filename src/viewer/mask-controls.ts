import { MASK_ENGINES, isCocoEngine, isOnnxEngine, ROOM_OBJECTS, ROOM_SURFACES } from '../shared/mask-engines.ts'
import { MASK_PRESETS } from '../shared/mask-presets.ts'

type Kind = typeof MASK_ENGINES[number]['kind']
type Preset = typeof MASK_PRESETS[number]

const groups: Record<Kind, string> = {
  prompt: 'Custom labels',
  indoor: 'Room scan',
  coco: 'Common objects · COCO',
  onnx: 'Local ONNX exports',
  wildlife: 'Animal sightings',
}

/** Show staging hints without treating a file check as proof that inference works. */
export function showMaskAvailability(root: HTMLElement, report: unknown) {
  const staged = (report as { maskModelFiles?: unknown } | null)?.maskModelFiles
  if (!Array.isArray(staged)) return // Older or unreachable server.
  for (const entry of root.querySelectorAll<HTMLOptionElement>('#mask-engine option')) {
    if (!isCocoEngine(entry.value) && !isOnnxEngine(entry.value)) continue
    const label = MASK_ENGINES.find(m => m.id === entry.value)!.label
    entry.textContent = staged.includes(entry.value) ? label : label + ' · Needs setup'
  }
}

/** Edits can narrow a saved focus list. Only an explicit choice can add a different name. */
function bindFocusPass(root: HTMLElement, engine: HTMLSelectElement, prompt: HTMLInputElement) {
  const option = root.querySelector<HTMLElement>('#mask-focus-option')!
  const toggle = root.querySelector<HTMLInputElement>('#mask-focus')!
  const targets = root.querySelector<HTMLElement>('#mask-focus-targets')!
  const first = root.querySelector<HTMLSelectElement>('#mask-focus-first')!
  const second = root.querySelector<HTMLSelectElement>('#mask-focus-second')!
  const drafts = new Map<string, { enabled: boolean; labels: readonly string[] }>()
  let preset: Preset | undefined

  function names() {
    if (engine.value !== 'grounded-sam2' || /[.;]/.test(prompt.value)) return []
    const labels = prompt.value.split(',').map(word => word.trim()).filter(Boolean)
    // Match server normalization while preserving the spelling visible in the prompt.
    return [...new Map(labels.map(label => [label.toLowerCase().replace(/\s+/gu, ' '), label])).values()]
  }
  function refresh() {
    const available = names()
    const draft = drafts.get(preset?.id ?? 'custom')
    const wanted = draft?.labels ?? preset?.focusLabels ?? []
    const selected = wanted.filter(label => available.includes(label))
    option.hidden = available.length < 2
    toggle.checked = !option.hidden && (draft?.enabled ?? !!preset) && selected.length > 0
    targets.hidden = !toggle.checked
    first.replaceChildren(...available.map(label => new Option(label, label)))
    if (selected[0]) first.value = selected[0]
    second.replaceChildren(new Option('None', ''), ...available.filter(label => label !== first.value)
      .map(label => new Option(label, label)))
    second.value = selected[1] ?? ''
  }
  function save() {
    const labels = [first.value, second.value].filter(Boolean)
    drafts.set(preset?.id ?? 'custom', { enabled: toggle.checked, labels })
    refresh()
  }
  toggle.addEventListener('change', save)
  first.addEventListener('change', () => {
    if (first.value === second.value) second.value = ''
    save()
  })
  second.addEventListener('change', save)
  return {
    sync(list?: Preset) {
      preset = list
      refresh()
    },
    payload() {
      if (!toggle.checked) return {}
      const available = names()
      const focusLabels = [first.value, second.value].filter(label => available.includes(label))
      return available.length >= 2 && focusLabels.length ? { focusLabels: focusLabels.join(', ') } : {}
    },
  }
}

export function bindMaskControls(root: HTMLElement) {
  const engine = root.querySelector<HTMLSelectElement>('#mask-engine')!
  const help = root.querySelector<HTMLElement>('#mask-model-help')!
  const preset = root.querySelector<HTMLSelectElement>('#mask-preset')!
  const presetOption = root.querySelector<HTMLElement>('#mask-preset-option')!
  const guidance = root.querySelector<HTMLElement>('#mask-preset-help')!
  const reset = root.querySelector<HTMLButtonElement>('#mask-preset-reset')!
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
  const species = root.querySelector<HTMLInputElement>('#mask-species')!
  const focusPass = bindFocusPass(root, engine, prompt)
  function syncSpecies() {
    species.disabled = !bioclip.checked
    if (species.disabled) species.checked = false
  }
  syncSpecies()
  bioclip.addEventListener('change', syncSpecies)

  for (const [kind, label] of Object.entries(groups)) {
    const group = document.createElement('optgroup')
    group.label = label
    for (const model of MASK_ENGINES) {
      if (model.kind === kind) group.append(new Option(model.label, model.id))
    }
    if (group.childElementCount) engine.append(group)
  }

  for (const view of new Set(MASK_PRESETS.map(p => p.view))) {
    const group = document.createElement('optgroup')
    group.label = view
    for (const list of MASK_PRESETS) {
      if (list.view === view) group.append(new Option(list.label, list.id))
    }
    preset.append(group)
  }

  // Only RF-DETR sizes share a class list. EoMT also supports surfaces and
  // each local export can have an entirely different vocabulary.
  const drafts = new Map<string, string>()
  let key = 'custom'
  let current: Kind = 'prompt'
  let activePreset: Preset | undefined
  function selectModel() {
    const model = MASK_ENGINES.find(m => m.id === engine.value)
    if (!model) return
    drafts.set(key, prompt.value)
    current = model.kind
    key = current === 'prompt' ? preset.value
      : current === 'coco' && model.id !== 'eomt-small-coco' ? 'coco' : model.id
    activePreset = MASK_PRESETS.find(p => p.id === key)
    presetOption.hidden = current !== 'prompt'
    guidance.hidden = !activePreset
    help.textContent = model.description
    prompt.value = drafts.get(key) ?? activePreset?.prompt ?? ''
    prompt.disabled = promptOption.hidden = current === 'wildlife' || current === 'indoor'
    promptLabel.textContent = key === 'eomt-small-coco' ? 'COCO labels or surfaces such as wall, floor, ceiling'
      : current === 'onnx' ? 'Exact export class names, separated by commas'
      : current === 'coco' ? 'Exact COCO labels, separated by commas'
      : 'Object names, separated by commas'
    prompt.placeholder = current === 'onnx' ? 'Leave blank for all export classes'
      : current === 'coco' ? 'Leave blank for all COCO classes' : 'Leave blank for common room objects'
    syncFilters()
    forwardOption.hidden = current !== 'prompt' || !!activePreset
    syncBudget()
  }

  function syncFilters() {
    focusPass.sync(activePreset)
    const hint = !activePreset ? '' : !prompt.value.trim()
      ? 'An empty list searches for common room objects. Choose Reset list to restore these names.'
      : activePreset.view + ' · ' + activePreset.guidance
    if (guidance.textContent !== hint) guidance.textContent = hint
    reset.hidden = !activePreset || prompt.value === activePreset.prompt
    filters.hidden = current !== 'coco' || !!prompt.value.trim()
    surfaces.hidden = key !== 'eomt-small-coco'
  }
  function fill(labels: string) {
    prompt.value = labels
    syncFilters()
    prompt.focus()
  }
  room.onclick = () => fill(ROOM_OBJECTS)
  surfaces.onclick = () => fill(ROOM_SURFACES)
  reset.onclick = () => { if (activePreset) fill(activePreset.prompt) }
  prompt.addEventListener('input', syncFilters)

  let evenBudget = budget.value
  function syncBudget() {
    if (!budget.disabled) evenBudget = budget.value
    budget.disabled = !forwardOption.hidden && forward.checked
    budget.value = budget.disabled ? '16' : evenBudget
  }
  selectModel()
  engine.addEventListener('change', selectModel)
  preset.addEventListener('change', () => {
    forward.checked = false
    selectModel()
  })
  forward.addEventListener('change', syncBudget)

  return () => ({
    engine: engine.value,
    bioclip: bioclip.checked,
    ...(bioclip.checked && species.checked ? { species: true } : {}),
    ...focusPass.payload(),
    ...(!prompt.disabled && prompt.value.trim() ? { prompt: prompt.value.trim() } : {}),
    ...(!forwardOption.hidden && forward.checked ? { preferForward: true } : {}),
    ...(budget.value !== '8' ? { maxFrames: Number(budget.value) } : {}),
    ...(threshold.value !== '0.3' ? { threshold: Number(threshold.value) } : {}),
  })
}
