import { button, el } from './dom.ts'
import { doorControls, materialControls } from './designChecks.ts'
import type { Visit } from './spatialVisits.ts'
import { placementTools, type PlacementHost } from './designPlacement.ts'
import {
  tally,
  auditLayout,
  alternativePosition,
  defaults,
  designStore,
  designReply,
  newItem,
  validateDraft,
  type DesignAPI,
  type Design,
  type DesignItem,
} from './design.ts'
import type { Point, Plan } from './guideChannel.ts'
import type { Guide, Turn } from './guideDialogue.ts'
import { urgentReply } from './urgentReply.ts'
import { honestReply } from './honestReply.ts'

interface Host {
  webgl: boolean
  placement?: PlacementHost
  visit(): Visit
  api: DesignAPI
  current(): boolean
  plan(): Plan | undefined
  record(): Turn['record']
  update(): void
}
const labelFor = (s: string) => s[0].toUpperCase() + s.slice(1)
const row = () => el('div', 'sg-row')
const centimetres = (n: number) => String(Math.round(n * 1000) / 10)
export function designPanel(host: Host) {
  const box = el('section', 'sg-design')
  box.setAttribute('aria-label', 'Kitchen designs')
  box.hidden = true
  const state = el('p', 'sg-helper')
  state.setAttribute('role', 'status')
  const store = designStore(host.api, host.current, render)
  let index = 0,
    placing = false,
    active = false
  let pending = false
  let doorway = 0,
    showDoors = false
  let furnished = false
  let adding: DesignItem['kind'] = 'dishwasher'
  const anchor =
    host.placement &&
    placementTools(host.placement, store, {
      plan: host.plan,
      record: host.record,
      active: () => active && host.current(),
      pending: () => pending || placing,
      refresh: () => {
        placing = false
        render()
      },
      update: (registration) => {
        placing = false
        apply((next) => {
          next.registration = registration
        }, true)
      },
    })
  const abandon = () =>
    !store.busy() && ((!store.dirty() && !pending) || window.confirm('Discard this unsaved design?'))
  const selected = (d: Design) => d.layouts[d.selected]
  const start = () => {
    anchor?.clear()
    doorway = 0
    showDoors = false
    box.inert = false
    pending = false
    active = true
    box.hidden = false
    placing = false
    index = 0
    void store.load(host.record())
  }
  function close() {
    anchor?.clear()
    doorway = 0
    showDoors = false
    box.inert = false
    pending = false
    active = false
    furnished = false
    box.hidden = true
    placing = false
    store.reset()
    box.replaceChildren()
  }
  function snapshot() {
    const d = store.value(),
      plan = host.plan()
    if (!active || !d || !plan) return
    const layout = selected(d)
    return { furnished, items: layout.items, focus: layout.items[index]?.id, report: auditLayout(d, plan) }
  }
  function apply(change: (design: Design) => void, preserve = false) {
    const prev = store.value()
    if (!active || !prev || store.busy()) return
    const next = structuredClone(prev)
    change(next)
    if (!preserve) next.decision = 'draft'
    try {
      validateDraft(next)
    } catch {
      state.textContent = 'Invalid change. Check field lengths, units and limits.'
      return
    }
    store.edit(next)
  }
  function patch(fields: Partial<DesignItem>) {
    apply((d) => Object.assign(selected(d).items[index], fields))
  }
  function pick(p: Point | null) {
    if (box.inert) return
    if (anchor?.picking()) return anchor.pick(p)
    if (pending || !active || !placing || store.busy() || !p) return
    placing = false
    patch({ x: p[0], z: p[1] })
  }
  function input(label: string, value: string, length: number) {
    const field = el('label', '', label),
      control = el('input')
    control.autocomplete = 'off'
    control.type = 'text'
    control.maxLength = length
    control.value = value
    field.append(control)
    return { field, control }
  }
  function lock(form: HTMLFormElement) {
    pending = true
    for (const other of box.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
      'button,select,input',
    ))
      if (!form.contains(other)) other.disabled = true
    state.textContent = 'Apply or cancel these field changes before saving.'
  }
  function fields(d: Design, item: DesignItem | undefined) {
    const form = el('form', 'sg-design-grid')
    const layout = selected(d)
    function numeric(label: string, value: number | null, min: number, max: number, optional = false) {
      const { field, control } = input(label, value === null ? '' : centimetres(value), 10)
      control.type = 'number'
      control.inputMode = 'decimal'
      control.min = String(min)
      control.max = String(max)
      control.step = 'any'
      control.required = !optional
      if (optional) control.placeholder = 'Unknown'
      form.append(field)
      return control
    }
    const name = input('Option name', layout.name, 48)
    name.control.required = true
    const note = input('Decision note', d.note, 300)
    name.field.className = note.field.className = 'sg-wide'
    form.append(name.field)
    const aisle = numeric('Aisle (cm)', d.aisle, 5, 1000, true)
    const tol = numeric('Total ± (cm)', d.tolerance, 0, 100)
    const edits: Array<
      [keyof Pick<DesignItem, 'x' | 'z' | 'width' | 'depth' | 'height' | 'projection'>, HTMLInputElement]
    > = []
    if (item) {
      for (const [key, label, min, max] of [
        ['width', 'Width', 5, 600],
        ['depth', 'Depth', 5, 600],
        ['height', 'Height', 5, 600],
        ['projection', 'Open reach', 0, 300],
        ['x', 'Center X', -50000, 50000],
        ['z', 'Center Z', -50000, 50000],
      ] as const) {
        edits.push([key, numeric(label + ' (cm)', item[key], min, max)])
      }
    }
    const commit = el('button', 'sg-fill sg-wide', 'Apply dimensions and note')
    commit.type = 'submit'
    const reset = button('Cancel field changes', () => render())
    reset.hidden = true
    reset.className = 'sg-wide'
    form.append(note.field, commit, reset)
    form.oninput = () => {
      reset.hidden = false
      lock(form)
    }

    form.onsubmit = (e) => {
      e.preventDefault()
      apply((next) => {
        next.aisle = aisle.value === '' ? null : aisle.valueAsNumber / 100
        next.tolerance = tol.valueAsNumber / 100
        next.note = note.control.value.trim()
        selected(next).name = name.control.value.trim()
        const obj = selected(next).items[index]
        for (const [key, control] of edits) obj[key] = control.valueAsNumber / 100
        if (obj && !obj.projection) obj.open = false
      })
    }
    return form
  }
  function render() {
    if (!active) return
    pending = false
    const d = store.value(),
      plan = host.plan()
    const reload = button('Reload', () => {
      if (abandon()) start()
    })
    reload.disabled = store.busy()
    state.textContent = store.message()
    const actions = row()
    const save = button('Save design', () => void store.save())
    save.disabled = !!anchor?.picking() || !d || !store.dirty() || store.busy() || store.conflict()
    save.className = 'sg-fill'
    actions.append(save, reload)
    box.replaceChildren(actions, state)
    if (!d || !plan) {
      host.update()
      return
    }
    const layout = selected(d)
    const item = layout.items[index]
    const report = auditLayout(d, plan)
    const body = el('fieldset')
    body.disabled = store.busy() || !!anchor?.picking()
    if (layout.items.length && !anchor?.picking()) {
      const presentation = row()
      const hint = el('span', 'sg-helper')
      hint.setAttribute('role', 'status')
      const preview = button('Furnished view', () => {
        furnished = !furnished
        preview.setAttribute('aria-pressed', String(furnished))
        host.update()
      })
      preview.setAttribute('aria-pressed', String(furnished))
      // A delayed GLB export must not outlive its visit, permissions or draft.
      const download = button('Export furniture', async () => {
        const current = () =>
          host.current() && active && !pending && !box.inert && download.isConnected && store.value() === d
        if (!current() || download.disabled) return
        if (
          !window.confirm(
            'Download this proposed furniture as a private, editable GLB? It includes item sizes and relative positions. It excludes the scan, photos, names, notes and anchors.',
          )
        )
          return
        download.disabled = true
        hint.textContent = 'Preparing furniture…'
        try {
          const { furnitureFile } = await import('./furniture-file.ts')
          if (!current()) return
          const data = await furnitureFile(layout.items)
          if (!current()) return
          const url = URL.createObjectURL(new Blob([data], { type: 'model/gltf-binary' }))
          const link = el('a')
          link.download = 'proposed-furniture.glb'
          link.href = url
          try {
            link.click()
          } finally {
            setTimeout(() => URL.revokeObjectURL(url), 30000)
          }
          hint.textContent = 'Private GLB prepared. Open it in Blender to edit the pieces.'
        } catch {
          if (current()) hint.textContent = 'Could not prepare furniture. Try again.'
        } finally {
          if (current()) download.disabled = false
        }
      })
      if (host.webgl) presentation.append(preview)
      presentation.append(download)
      const section = el('div', 'sg-design-preview')
      section.append(presentation, hint)
      if (store.busy() || placing) preview.disabled = download.disabled = true
      box.append(section)
    }
    if (anchor) {
      const placement = anchor.view(d, plan)
      placement.inert = store.busy()
      box.append(placement)
    } else {
      box.append(
        el(
          'p',
          'sg-helper',
          'To place furniture, reopen with both 3D room and What if permissions in Memory.',
        ),
      )
    }
    const options = row()
    d.layouts.forEach((l, i) => {
      const choice = button(l.name, () => {
        if (i === d.selected) return
        index = 0
        placing = false
        apply((next) => {
          next.selected = i
        })
      })
      choice.setAttribute('aria-pressed', String(i === d.selected))
      options.append(choice)
    })
    const duplicate = button('Duplicate', () => {
      placing = false
      apply((next) => {
        const clone = structuredClone(layout)
        let n = 1
        while (d.layouts.some((l) => l.name === 'Option ' + n)) n++
        clone.name = 'Option ' + n
        next.selected = next.layouts.push(clone) - 1
      })
    })
    duplicate.disabled = d.layouts.length >= 3
    options.append(duplicate)
    const all = el('div', 'sg-design-compare')
    d.layouts.forEach((l, i) => {
      const a = auditLayout(d, plan, i)
      all.append(
        el(
          'p',
          '',
          l.name +
            ' · ' +
            tally(l.items.length, 'item') +
            ' · ' +
            (a.gap ? 'gap ' + a.gap : 'gap unknown') +
            ' · ' +
            tally(a.warnings.length, 'warning'),
        ),
      )
    })
    const addRow = row(),
      kind = el('select')
    kind.setAttribute('aria-label', 'Furniture or appliance')
    for (const key of Object.keys(defaults)) kind.add(new Option(labelFor(key), key))
    kind.value = adding
    kind.onchange = () => {
      adding = kind.value as DesignItem['kind']
    }
    const add = button('Add item', () => {
      const path = plan.outlines[0]
      const centre = ([0, 1] as const).map(
        (i) => Math.round((1000 * path.reduce((n, p) => n + p[i], 0)) / path.length) / 1000,
      ) as Point
      placing = false
      apply((next) => {
        index = selected(next).items.push(newItem(adding, centre)) - 1
      })
    })
    add.disabled = layout.items.length >= 24
    addRow.append(kind, add)
    body.append(options, all, addRow)
    const visit = host.visit()
    // Visit-to-visit alignment alone says nothing about an independent floor drawing.
    const registered = () => {
      const current = host.visit()
      return (
        host.current() &&
        current.visitId === visit.visitId &&
        current.revision === visit.revision &&
        current.aligned &&
        !!current.frameId &&
        current.frameId === plan.frameId &&
        host.plan()?.frameId === current.frameId
      )
    }
    const matched = registered()
    if (!matched && visit.objects.some((o) => o.confirmed && o.positionM)) {
      body.append(
        el(
          'p',
          'sg-helper',
          'Independent floor plan. Confirm the visit coordinates when attaching plans to use reviewed positions.',
        ),
      )
    }
    const observations = visit.objects.filter(
      (o) =>
        matched &&
        o.confirmed &&
        o.positionM &&
        Math.abs(o.positionM[0]) <= 500 &&
        Math.abs(o.positionM[2]) <= 500 &&
        !layout.items.some((other) => other.observedId === o.objectId),
    )
    if (observations.length && layout.items.length < 24) {
      const pick = el('select')
      pick.setAttribute('aria-label', 'Reviewed object')
      observations.forEach((o, i) => pick.add(new Option(o.label, String(i))))
      const source = el('details', 'sg-check')
      source.append(
        el('summary', '', 'Start from a reviewed object'),
        pick,
        el(
          'p',
          'sg-helper',
          'Uses the reviewed position and the furniture type above. Verify the example dimensions and rotation.',
        ),
        button('Use reviewed position', () => {
          const o = observations[Number(pick.value)]
          if (!o?.positionM || !registered()) return
          const [x, , z] = o.positionM
          placing = false
          apply((next) => {
            index = selected(next).items.push({ ...newItem(adding, [x, z]), observedId: o.objectId }) - 1
          })
        }),
      )
      body.append(source)
    }
    if (item) {
      const select = el('select')
      select.setAttribute('aria-label', 'Selected design item')
      layout.items.forEach((o, i) =>
        select.add(
          new Option(
            i +
              1 +
              ' · ' +
              labelFor(o.kind) +
              ' · ' +
              centimetres(o.width) +
              ' × ' +
              centimetres(o.depth) +
              ' cm' +
              (o.open ? ' · open' : ''),
            String(i),
          ),
        ),
      )
      select.value = String(index)
      select.onchange = () => {
        placing = false
        index = Number(select.value)
        render()
      }
      const edits = row()
      const move = button(placing ? 'Cancel move' : 'Move item', () => {
        placing = !placing
        render()
      })
      move.setAttribute('aria-pressed', String(placing))
      edits.append(
        move,
        button('Rotate ' + item.rotation + '°', () =>
          patch({ rotation: ((item.rotation + 90) % 360) as DesignItem['rotation'] }),
        ),
      )
      if (item.projection)
        edits.append(button(item.open ? 'Close panel' : 'Open panel', () => patch({ open: !item.open })))
      edits.append(
        button('Remove item', () => {
          placing = false
          apply((next) => {
            selected(next).items.splice(index, 1)
            index = Math.max(0, index - 1)
          })
        }),
      )
      body.append(select, edits)
      if (item.observedId) {
        const original = visit.objects.find((o) => o.confirmed && o.objectId === item.observedId)
        if (original?.positionM && matched) {
          const [x, , z] = original.positionM
          const offset = centimetres(Math.hypot(item.x - x, item.z - z))
          body.append(el('p', 'sg-helper', original.label + ' · ' + offset + ' cm from reviewed position'))
          if (x !== item.x || z !== item.z)
            body.append(
              button('Return to observed position', () => {
                if (registered()) patch({ x, z })
              }),
            )
        }
      }
      if (report.conflicts.includes(item.id)) {
        const alternative = button('Find another position', () => {
          const candidate = alternativePosition(d, plan, index)
          if (!candidate) {
            state.textContent = 'No clear position found nearby. Try another room or rotate the item.'
            return
          }
          const [x, z] = candidate
          const offer = el('div', 'sg-check')
          const position = centimetres(Math.hypot(item.x - x, item.z - z))
          offer.append(
            el(
              'p',
              'sg-helper',
              'Move ' +
                item.kind +
                ' by ' +
                position +
                ' cm to X ' +
                centimetres(x) +
                ', Z ' +
                centimetres(z) +
                ' cm. Check the route separately.',
            ),
            button('Try this position', () => {
              placing = false
              patch({ x, z })
            }),
            button('Keep current position', () => render()),
          )
          alternative.replaceWith(offer)
        })
        body.append(alternative)
      }
    }
    const alert = el('div', 'sg-design-alert')
    alert.setAttribute('aria-live', 'polite')
    alert.append(
      el(
        'strong',
        '',
        report.gap ? 'Gap at appliance · ' + report.gap : 'Gap needs a measured aisle and one item',
      ),
    )
    if (layout.items.filter((i) => i.open).length > 1)
      alert.firstChild!.textContent = 'Measure between the two open panels separately.'
    if (report.front) alert.append(el('p', '', 'To next draft item · ' + report.front))
    report.warnings.forEach((reason) => alert.append(el('p', '', reason)))
    body.append(
      alert,
      el(
        'p',
        'sg-helper',
        'Sizes start as examples. Aisle and uncertainty apply to every option. Verify the partial outline and doors on site.',
      ),
    )
    if (doorway >= plan.openings.length) doorway = 0
    const controls = doorControls(
      d,
      plan,
      doorway,
      item,
      report,
      (i) => {
        doorway = i
        showDoors = true
        render()
      },
      (door) => {
        placing = false
        showDoors = true
        apply((next) => {
          const target = selected(next)
          const doors = (target.doors ?? []).filter((value) => value.opening !== doorway)
          if (door) doors.push(door)
          if (doors.length) target.doors = doors
          else delete target.doors
        })
      },
      lock,
      render,
    )
    controls.open = showDoors
    controls.ontoggle = () => {
      if (controls.isConnected) showDoors = controls.open
    }
    body.append(controls)
    const form = fields(d, item)
    const decisions = row()
    const prefer = button(d.decision === 'preferred' ? 'Preferred · undo' : 'Mark preferred', () =>
      apply((next) => {
        next.decision = next.decision === 'preferred' ? 'draft' : 'preferred'
      }, true),
    )
    prefer.setAttribute('aria-pressed', String(d.decision === 'preferred'))
    decisions.append(prefer)
    if (d.layouts.length > 1)
      decisions.append(
        button('Remove option', () => {
          if (!window.confirm('Remove the selected option from this draft?')) return
          index = 0
          placing = false
          apply((next) => {
            next.layouts.splice(next.selected, 1)
            next.selected = 0
          })
        }),
      )
    const history = el('details')
    history.append(el('summary', '', 'Saved decisions'))
    for (const h of [...(store.state()?.history ?? [])].reverse()) {
      history.append(
        el('p', '', 'v' + h.version + ' · ' + h.name + ' · ' + h.decision + (h.note ? ' — ' + h.note : '')),
      )
    }
    if (store.state()?.design)
      history.append(
        button('Delete designs in Memory', () => {
          if (
            window.confirm(
              'Delete all What if options, placement and history for this record? The scan stays unchanged.',
            )
          ) {
            index = 0
            placing = false
            void store.save(true)
          }
        }),
      )
    body.append(form, materialControls(plan), decisions, history)
    box.append(body)
    host.update()
  }
  function answer(guide: Guide, question: string) {
    const d = store.value(),
      plan = host.plan()
    return (
      urgentReply(question)?.response ??
      honestReply(question, labelFor(guide)) ??
      (pending
        ? 'Apply your measurements first so I can use them.'
        : d && plan
          ? designReply(d, plan, guide, question)
          : 'Open a saved plan before discussing this design.')
    )
  }
  return {
    box,
    start,
    close,
    snapshot,
    answer,
    pick,
    abandon,
    active: () => active,
    placing: () => placing || !!anchor?.picking(),
    anchor,
    refreshPlacement() {
      if (active && !pending && !box.inert && !store.busy() && !anchor?.picking()) render()
    },
    furnished: () => furnished,
    enter: () => anchor?.binding(snapshot()?.focus, furnished),
    setActive(on: boolean) {
      box.inert = on
      if (!on) anchor?.end()
    },
  }
}
