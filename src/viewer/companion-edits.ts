import type { SceneReply } from '../agents/scene-companion.ts'
import { MAX_LABEL_CHARS, squeezeText } from '../shared/tag-limits.ts'
import { askSheet } from '../ui/ask-sheet.ts'
import { thingTitle } from '../ui/fp/walk-copy.ts'
import { spatialCommand, type Intent, type SpatialEdit } from './spatial-command.ts'

/** A snapshot, never a live node or an id supplied by a language model. */
interface Match {
  id: string
  scanId: string
  targetId: string
  editScan: string
  editTarget: string
  roomId: string
  room: string
  name: string
  selected: boolean
  linked: boolean
  confidence?: number | null
  /** No one has named it and the app isn't sure what it is in at least one scan it was seen in (a chip there says “Sofa?”). */
  unsure?: boolean
  multi?: boolean
  metric?: boolean
}
interface UndoRename { from: string; to: string; run: () => void }
interface Editor {
  /** Includes account, Place, selected scans, and the edit revision. */
  version(): string | null
  things(): Match[]
  busy(): boolean
  highlight(item: Match): boolean
  rename(item: Match, label: string): Promise<UndoRename | null>
  apply(item: Match, change: SpatialEdit, keep?: Match): Promise<(() => void) | null>
  describe(item: Match): string
  photos(item: Match): void
  notify(message: string, undo?: () => void): void
}

const stale = 'The selection or scene changed. Ask again to review the current object.'
const syntax = 'Try “highlight desk” or “rename desk to workbench”. Select an object and use “rename this to …” to be specific.'
const local = (answer: string, actions?: SceneReply['actions']): SceneReply =>
  ({ local: true, source: 'In this editor', answer, ...(actions ? { actions } : {}) })
const clean = (s: string) => squeezeText(s.trim().replace(/^["“](.*)["”]$/, '$1'))
const same = (a: Match, b: Match) => a.id === b.id && a.scanId === b.scanId &&
  a.targetId === b.targetId && a.roomId === b.roomId && a.name === b.name && a.linked === b.linked &&
  a.editScan === b.editScan && a.editTarget === b.editTarget && a.multi === b.multi && a.metric === b.metric &&
  // A pick reads it to decide whether a rename to the name it shows is offered (choose).
  a.unsure === b.unsure

/** Only explicit user commands enter this path. A remote find suggestion can focus a node, never propose a write. */
export function companionEdits(editor: Editor) {
  let serial = 0
  const offered = new Map<string, () => void>()
  let last: { version: string; undo: UndoRename } | undefined
  let recent: { version: string; edit: SpatialEdit; description: string; run: () => void } | undefined

  function offer(label: string, run: () => void, icon: 'locate-fixed' | 'pencil' | 'undo-2' = 'locate-fixed') {
    const id = 'editor:' + ++serial
    const version = editor.version()
    offered.set(id, () => {
      if (!version || version !== editor.version()) return editor.notify(stale)
      if (editor.busy()) return editor.notify('Finish your current edit first.')
      run()
    })
    // Keep earlier answers usable without retaining a long walk's entire catalogue.
    if (offered.size > 32) offered.delete('editor:' + (serial - 32))
    return { id, label, icon }
  }

  function matches(query: string) {
    const needle = clean(query.replace(/^the\s+/i, '')).toLowerCase()
    const all = editor.things()
    if (/^(?:this|it|that|selected|(?:this|that|selected) (?:thing|object))$/.test(needle)) return all.filter(t => t.selected)
    const exact = all.filter(t => t.name.toLowerCase() === needle)
    return exact.length ? exact : all.filter(t => t.name.toLowerCase() + 's' === needle)
  }

  async function choose(item: Match, to?: string) {
    if (!editor.things().some(t => same(t, item) && (!item.selected || t.selected))) return editor.notify(stale)
    if (!editor.highlight(item)) return editor.notify('The 3D object is unavailable. Check that its scan finished loading.')
    if (!to) return
    // One of several matches, picked from the list, may already show this name. Saving it still confirms an unsure one.
    if (!item.unsure && thingTitle(to) === item.name) return editor.notify('That object already has this name.')
    // Focusing an item at Home can intentionally narrow the scope to its room.
    const version = editor.version()
    if (!version) return editor.notify(stale)
    const approved = await askSheet({
      title: 'Rename this object?',
      lines: [item.room + ' · “' + item.name + '” → “' + to + '”',
        item.linked ? 'This changes the name in every linked scan.' : 'This changes the name in this scan.'],
      confirm: 'Save rename', cancel: 'Cancel',
    })
    if (approved !== true) return
    if (editor.busy() || version !== editor.version() || !editor.things().some(t => t.selected && same(t, item))) return editor.notify(stale)
    const undo = await editor.rename(item, to)
    const saved = editor.version()
    if (!undo || !saved) return
    last = { version: saved, undo }
    recent = undefined
    editor.notify('Renamed “' + item.name + '” to “' + to + '”.', undo.run)
  }

  async function review(item: Match, intent: Intent, keep?: Match) {
    const current = () => {
      const rows = editor.things()
      return rows.some(t => t.selected && same(t, item)) && (!keep || rows.some(t => same(t, keep)))
    }
    if (!editor.things().some(t => same(t,item) && (!item.selected || t.selected)) || !editor.highlight(item)) return editor.notify(stale)
    const version = editor.version()
    if (!version || !current()) return editor.notify(stale)
    const op = intent.edit.op
    const verb = op[0]!.toUpperCase() + op.slice(1)
    const subject = item.name + (keep ? ' → ' + keep.name : '') + ' · ' + item.room
    if (await askSheet({ title:verb + (keep ? ' these tags?' : ' this tag?'),
      lines:[subject, intent.detail, 'Undo is available after saving.'], confirm:verb + (keep ? ' tags' : ' tag'), cancel:'Cancel' }) !== true) return
    if (editor.busy() || version !== editor.version() || !current()) return editor.notify(stale)
    const run = await editor.apply(item, intent.edit, keep)
    const saved = editor.version()
    if (!run || !saved) return
    last = undefined
    recent = { version:saved, edit:intent.edit, description:subject, run }
    editor.notify(verb + ' saved · ' + subject, run)
  }

  function command(question: string): SceneReply | null {
    const text = question.trim().replace(/[.?!]+$/, '').trim()
      .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '')
    const restore = /^(?:restore|undelete)(?: (?:the )?(.+))?$/i.exec(text)
    const undo = /^undo(?: (?:my |the )?(?:last )?(move|resize|merge|delete|edit|change))?$/i.exec(text)
    if (restore || (undo && (recent || undo[1]))) {
      const name = restore?.[1]?.toLowerCase()
      const op = undo?.[1]?.toLowerCase()
      if (!recent || recent.version !== editor.version() || (restore && recent.edit.op !== 'delete') ||
        (name && !['it','that','last deletion','last tag'].includes(name) && name !== recent.description.split(' · ')[0]!.toLowerCase()) ||
        (op && !['change','edit',recent.edit.op].includes(op))) return local('No matching recent edit to undo here. Check Undo in the editor.')
      const title = restore ? 'Restore tag' : 'Undo ' + recent.edit.op
      return local(title + ' · ' + recent.description + '?', [offer(title, recent.run, 'undo-2')])
    }
    if (/^undo(?: (?:my |the )?(?:last )?(?:rename|name change))?$/i.test(text)) {
      const action = last?.version === editor.version() ? last.undo : null
      if (!action) return local('There’s no recent Companion rename to undo here. Check Undo in the editor for other changes.')
      return local('Restore “' + action.from + '” in place of “' + action.to + '”?', [offer('Undo rename', action.run, 'undo-2')])
    }
    const intent = spatialCommand(text)
    if (intent) {
      const candidates = matches(intent.subject)
      if (candidates.length !== 1) return local('Select one tag in Things and use “this” to identify it.', [{id:'things',label:'Show things'}])
      const item = candidates[0]!
      if (item.multi) return local('This object links multiple sightings. Review its individual scans in Things first.')
      if (intent.edit.op === 'move' && !item.metric) return local('Verify the scan scale and placement before moving a tag in meters.')
      const merging = intent.edit.op === 'merge'
      const survivors = intent.edit.op === 'merge' ? matches(intent.edit.survivor).filter(t => t.scanId === item.scanId && t.targetId !== item.targetId) : []
      const keep = survivors[0]
      if (merging && (survivors.length !== 1 || keep?.multi)) return local('Choose two distinct, unambiguous tags from the same scan.')
      return local(item.name + (keep ? ' → ' + keep.name : '') + ' · ' + item.room + '. ' + intent.detail,
        [offer('Review ' + intent.edit.op, () => void review(item, intent, keep), 'pencil')])
    }
    if (/^(?:move|resize|merge|delete|remove|restore|undelete)\b/i.test(text)) {
      return local('Select a tag. Try “move this 20 cm up”, “resize this to 110%”, “merge this into desk” or “delete this”.')
    }
    const proof = /^(?:show (?:the )?evidence for|inspect|measure|show (?:the )?source for) (.+)$/i.exec(text)
    if (proof) {
      const rows = matches(proof[1]!)
      if (rows.length !== 1) return local('Select a single tag and ask “inspect this”.', [{id:'things',label:'Show things'}])
      const item = rows[0]!
      return local(editor.describe(item), [offer('Highlight ' + item.name, () => void choose(item)),
        offer('Check photos', () => {
          if (!editor.things().some(t => same(t, item)) || !editor.highlight(item)) return editor.notify(stale)
          editor.photos(item)
        })])
    }
    if (!/^(?:rename|highlight)\b/i.test(text)) return null
    const rename = /^rename\s+("[^"]+"|“[^”]+”|.+?)\s+to\s+(.+)$/i.exec(text)
    const query = rename?.[1] ?? /^highlight\s+(.+)$/i.exec(text)?.[1]
    const to = rename && clean(rename[2]!)
    if (!query || !clean(query) || (rename && !to)) return local(syntax)
    if (to && (to.length > MAX_LABEL_CHARS || /[\u0000-\u001f\u007f]/.test(to))) {
      return local('Use a single line of up to ' + MAX_LABEL_CHARS + ' characters for the new name.')
    }
    const found = matches(query)
    if (!found.length) return local('I couldn’t match that to a loaded object in this view. ' + syntax, [{ id: 'things', label: 'Show things' }])
    if (found.length > 8) return local('I found ' + found.length + ' matches. Select one in Things first. ' + syntax, [{ id: 'things', label: 'Show things' }])
    const first = found[0]!
    // A name is shown with its first letter a capital (thingTitle), so “sofa” for “Sofa” would save a change nobody sees.
    // When every match already shows it, a list to pick from would only lead to that answer.
    // A thing the app isn't sure of is still offered: saving the name it shows confirms it, as its sheet's Yes does.
    if (to && found.every(t => !t.unsure && thingTitle(to) === t.name)) {
      return local(found.length === 1 ? 'That object already has this name.' : 'Those objects already have this name.')
    }
    const where = (t: Match) => t.name + ' · ' + t.room
    const prompt = found.length === 1 ? where(first) + '.' : 'Which object do you mean?'
    return local(prompt + (to ? ' Review the change to “' + to + '” before saving.' : ''), found.map((t, i) =>
      offer(found.length === 1 ? to ? 'Review rename' : 'Highlight ' + t.name : (i + 1) + '. ' + where(t),
        () => void choose(t, to || undefined), to ? 'pencil' : 'locate-fixed')))
  }

  /**
   * How many, whether there is one, where it is and what is here, read from the labels on the scans in view. For when no
   * Hub answers: it counts names and nothing else, and says so.
   */
  function fromLabels(question: string): SceneReply | null {
    const text = question.trim().toLowerCase().replace(/[’]/g, "'").replace(/[.?!]+$/, '').trim()
    const things = editor.things()
    const note = 'This counts the labels in the scans shown. A scan can miss a thing, or label one twice. Companion Hub did not answer.'
    const reply = (answer: string, actions: NonNullable<SceneReply['actions']>): SceneReply =>
      ({ local: true, source: 'From this scan’s labels', answer: answer + ' ' + note, actions })
    const show = [{ id: 'things', label: 'Show things' }]
    if (/^(?:what(?:'s| is| things are| objects are)|which things are|list (?:the )?(?:things|objects)|what do you see)(?: (?:in|inside|here|there|this|the|my|room|house|home|place|scan|view))*$/.test(text)) {
      if (!things.length) return reply('Nothing is labelled here yet.', show)
      const counts = new Map<string, number>()
      for (const { name } of things) counts.set(name, (counts.get(name) ?? 0) + 1)
      const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12)
        .map(([name, n]) => n > 1 ? name + ' (' + n + ')' : name)
      return reply(things.length + (things.length === 1 ? ' thing is' : ' things are') + ' labelled: ' + top.join(', ') +
        (counts.size > top.length ? ' and ' + (counts.size - top.length) + ' more kinds.' : '.'), show)
    }
    const end = "(?: (?:(?:are|is|do|does|did|have|has|can|could)\\b.*|there\\b.*|(?:in|inside|at|on|around|near|here|upstairs|downstairs)\\b.*))?$"
    const asked = new RegExp('^(?:how many|count(?: up)?|(?:what is |what\'s )?the number of) (.+?)' + end).exec(text)
      ?? new RegExp('^(?:(?:do|did) (?:i|we|you) (?:have|see)|have (?:i|we) got|is there|are there) (.+?)' + end).exec(text)
      ?? new RegExp('^where(?:\'s| is| are) (.+?)' + end).exec(text)
    const words = asked?.[1]?.replace(/^(?:(?:the|my|our|all|any|a|an|some|of)\s+)+/, '').trim()
    if (!words || words.length > 60) return null
    const single = (s: string) => s.replace(/ies$/, 'y').replace(/(ch|sh|ss|x)es$/, '$1').replace(/([^su])s$/, '$1')
    const kind = single(words)
    // “Office chair” is a chair, and “chair cushion” isn't.
    const found = things.filter(({ name }) => {
      const own = single(name.toLowerCase())
      return own === kind || own.endsWith(' ' + kind)
    })
    if (!found.length) return reply('No ' + kind + ' is labelled here.', [{ id: 'photos', label: 'Check photos' }, ...show])
    const places = new Map<string, number>()
    for (const t of found) {
      const place = t.name + (t.unsure ? ' (not sure)' : '') + ' · ' + t.room
      places.set(place, (places.get(place) ?? 0) + 1)
    }
    const each = [...places].slice(0, 8).map(([place, n]) => n > 1 ? place + ' (' + n + ')' : place)
    return reply(found.length + ' labelled: ' + each.join(', ') + (places.size > each.length ? ' and more.' : '.'),
      found.length > 3 ? show : found.map((t) => offer('Highlight ' + t.name, () => void choose(t))))
  }

  function addHighlights(reply: SceneReply) {
    const actions = reply.actions ?? []
    const referenced = new Set([...actions.flatMap(a => a.id.startsWith('find:') ? [a.id.slice(5)] : []),
      ...(reply.references ?? [])])
    const proofs = []
    const highlights = []
    for (const kind of referenced) {
      const found = matches(kind)
      if (found.length !== 1) continue
      const item = found[0]!
      highlights.push(offer('Highlight ' + item.name, () => void choose(item)))
      proofs.push(offer(editor.describe(item) + ' · Check photos', () => {
        if (!editor.things().some(t => same(t, item)) || !editor.highlight(item)) return editor.notify(stale)
        editor.photos(item)
      }))
    }
    // Highlight frames one node. Find searches the whole Place, including other rooms.
    return { ...reply, proofs, actions: [...highlights, ...actions] }
  }

  return {
    command, fromLabels, addHighlights,
    act(id: string) {
      const run = offered.get(id)
      if (run) run()
      else editor.notify(stale)
    },
  }
}
