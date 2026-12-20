import type { SceneReply } from '../agents/scene-companion.ts'
import { MAX_LABEL_CHARS, squeezeText } from '../shared/tag-limits.ts'
import { askSheet } from '../ui/ask-sheet.ts'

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
}
interface UndoRename { from: string; to: string; run: () => void }
interface Editor {
  /** Includes account, Place, selected scans, and the edit revision. */
  version(): string | null
  things(): Match[]
  busy(): boolean
  highlight(item: Match): boolean
  rename(item: Match, label: string): Promise<UndoRename | null>
  notify(message: string, undo?: () => void): void
}

const stale = 'The selection or scene changed. Ask again to review the current object.'
const syntax = 'Try “highlight desk” or “rename desk to workbench”. Select an object and use “rename this to …” to be specific.'
const local = (answer: string, actions?: SceneReply['actions']): SceneReply =>
  ({ local: true, source: 'In this editor', answer, ...(actions ? { actions } : {}) })
const clean = (s: string) => squeezeText(s.trim().replace(/^["“](.*)["”]$/, '$1'))
const same = (a: Match, b: Match) => a.id === b.id && a.scanId === b.scanId &&
  a.targetId === b.targetId && a.roomId === b.roomId && a.name === b.name && a.linked === b.linked &&
  a.editScan === b.editScan && a.editTarget === b.editTarget

/** Only explicit user commands enter this path. A remote find suggestion can focus a node, never propose a write. */
export function companionEdits(editor: Editor) {
  let serial = 0
  const offered = new Map<string, () => void>()
  let last: { version: string; undo: UndoRename } | undefined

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
    editor.notify('Renamed “' + item.name + '” to “' + to + '”.', undo.run)
  }

  function command(question: string): SceneReply | null {
    const text = question.trim().replace(/[.?!]+$/, '').trim()
      .replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '')
    if (/^undo(?: (?:my |the )?(?:last )?(?:rename|name change))?$/i.test(text)) {
      const action = last?.version === editor.version() ? last.undo : null
      if (!action) return local('There’s no recent Companion rename to undo here. Check Undo in the editor for other changes.')
      return local('Restore “' + action.from + '” in place of “' + action.to + '”?', [offer('Undo rename', action.run, 'undo-2')])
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
    if (found.length === 1 && to === first.name) return local('That object already has this name.')
    const where = (t: Match) => t.name + ' · ' + t.room
    const prompt = found.length === 1 ? where(first) + '.' : 'Which object do you mean?'
    return local(prompt + (to ? ' Review the change to “' + to + '” before saving.' : ''), found.map((t, i) =>
      offer(found.length === 1 ? to ? 'Review rename' : 'Highlight ' + t.name : (i + 1) + '. ' + where(t),
        () => void choose(t, to || undefined), to ? 'pencil' : 'locate-fixed')))
  }

  function addHighlights(reply: SceneReply) {
    const actions = reply.actions ?? []
    const highlights = actions.flatMap(({ id }) => {
      if (!id.startsWith('find:')) return []
      const found = matches(id.slice(5))
      return found.length === 1 ? [offer('Highlight ' + found[0]!.name, () => void choose(found[0]!))] : []
    })
    return { ...reply, actions: [...highlights, ...actions] }
  }

  return {
    command, addHighlights,
    act(id: string) {
      const run = offered.get(id)
      if (run) run()
      else editor.notify(stale)
    },
  }
}
