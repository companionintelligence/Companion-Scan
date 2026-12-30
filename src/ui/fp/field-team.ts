import type { FieldObservation } from '../../shared/field-observation.ts'
import type { TeamWork, TeamTicket } from '../../shared/field-work.ts'
import { fpButton } from './button.ts'
import { h } from './dom.ts'
import { openPage } from './page.ts'
import { bindObservationScope, privateRequest, type ObservationScope } from './observation-store.ts'

/** A receiving code grants no read permission. The server derives the exact
 * checklist wording from a saved revision when the owner confirms a send. */
export function fieldTeam(doc: Document, scope: ObservationScope, source?: FieldObservation) {
  const heading = h(doc, 'h1', 'fp-t-title', {}, ['Team tasks'])
  const status = h(doc, 'p', 'fp-field-help', { role: 'status' })
  const assignments = h(doc, 'div', 'obs-section')
  const invitation = h(doc, 'div', 'obs-section')
  const target = h(doc, 'div', 'obs-section')
  const reload = fpButton(doc, { label: 'Refresh tasks', block: true })
  const page = openPage(doc, {
    back: { label: source ? 'Capture' : 'Inbox' },
    heading,
    className: 'fp-observation',
    body: [heading, status, target, assignments, invitation],
    pinned: [reload],
    onClose() {
      forgetCode()
      unbind()
    },
  })
  const unbind = bindObservationScope(doc, scope, () => page.close())
  const current = () => page.open && scope.current()
  const help = (text: string) => h(doc, 'p', 'fp-field-help', {}, [text])
  const title = (text: string) => h(doc, 'h2', 'fp-t-heading', {}, [text])
  let busy = false
  async function task(action: string, data?: object) {
    const r = await privateRequest(scope, '/team' + action, data ? 'POST' : 'GET', data)
    if (!r.ok || !current()) throw Error('Unavailable')
    return r.json()
  }
  async function refresh(change?: () => Promise<string>) {
    if (!current() || busy) return
    busy = true
    status.textContent = change ? 'Updating…' : 'Checking your server…'
    reload.disabled = true
    try {
      const message = await change?.()
      const team: TeamWork = await task('')
      if (!current()) return
      draw(team)
      status.textContent =
        message ?? 'Only task text and progress are shared. Captures, notes, pins and Place access stay private.'
    } catch {
      forgetCode()
      target.replaceChildren()
      assignments.replaceChildren()
      invitation.replaceChildren()
      status.textContent =
        'Could not confirm the change. Refresh before trying again. Check the code and the saved capture.'
      status.scrollIntoView({ block: 'center' })
    } finally {
      busy = false
      reload.disabled = false
    }
  }
  let retained: HTMLElement | undefined
  let stopWatching: (() => void) | undefined
  function forgetCode() {
    stopWatching?.()
    stopWatching = undefined
    retained?.remove()
    retained = undefined
  }
  function watchCode(node: HTMLElement, code: string, expires: number) {
    forgetCode()
    retained = node
    const win = doc.defaultView!
    const hide = () => {
      if (node !== retained) return
      forgetCode()
      if (current()) status.textContent = 'Code no longer available. Refresh to check your tasks.'
    }
    let checking = false
    const check = async () => {
      if (Date.now() >= expires) return hide()
      if (checking || busy || doc.hidden || !current()) return
      checking = true
      try {
        if (!(await task('/valid', { code })).valid) hide()
      } catch {
        hide()
      } finally {
        checking = false
      }
    }
    const timeout = win.setTimeout(hide, Math.max(0, Math.min(600_000, expires - Date.now())))
    const interval = win.setInterval(check, 15_000)
    doc.addEventListener('visibilitychange', check)
    stopWatching = () => {
      doc.removeEventListener('visibilitychange', check)
      win.clearTimeout(timeout)
      win.clearInterval(interval)
    }
  }
  reload.onclick = () => {
    forgetCode()
    void refresh()
  }
  function assign(team: TeamWork) {
    target.replaceChildren()
    if (!source) return
    const remaining = source.checklist.filter(
      (t) => t.review !== 'verified' && !team.sent.some((s) => s.id === source.id && s.taskId === t.id),
    )
    if (!remaining.length) return
    const choices = h(doc, 'select', 'fp-input-el', { 'aria-label': 'Task to assign' })
    for (const t of remaining) choices.append(h(doc, 'option', '', { value: t.id }, [t.text]))
    const field = h(doc, 'input', 'fp-input-el', {
      'aria-label': 'Receiving code',
      placeholder: 'Paste receiving code',
      autocomplete: 'off',
      maxlength: '48',
      spellcheck: 'false',
    })
    const text = h(doc, 'p', 'fp-t-body')
    const button = fpButton(doc, { label: 'Assign this text for 7 days', block: true, kind: 'primary' })
    const clean = () => field.value.replace(/[\s-]/g, '').toLowerCase()
    const update = () => {
      text.textContent = remaining.find((t) => t.id === choices.value)?.text ?? ''
      button.disabled = !text.textContent || !/^[a-f0-9]{24}$/.test(clean())
    }
    field.oninput = choices.onchange = update
    update()
    button.onclick = () =>
      void refresh(async () => {
        await task('/assign', {
          id: source.id,
          updatedAt: source.updatedAt,
          taskId: choices.value,
          text: text.textContent,
          code: clean(),
        })
        return 'Assigned. You can revoke access under Sent.'
      })
    target.append(
      title('Assign one task'),
      help(
        'Ask your teammate to open Inbox → Team tasks on this server and send you a receiving code. Confirm who sent it.',
      ),
      h(doc, 'div', 'fp-input', {}, [choices]),
      help('Your teammate will see this text'),
      text,
      h(doc, 'div', 'fp-input', {}, [field]),
      button,
      help('Editing the server copy ends this assignment. Someone can keep text they already saw.'),
    )
  }
  function row(item: TeamTicket, sent: boolean) {
    const expiry = new Date(item.expires).toLocaleString()
    const button = fpButton(doc, { label: sent ? 'Revoke task' : 'Report done', block: true })
    button.hidden = !sent && item.reported
    button.onclick = () =>
      void refresh(async () => {
        await task(sent ? '/revoke' : '/report', { ticket: item.ticket })
        return sent ? 'Access revoked.' : 'Reported. The sender still needs to check the evidence.'
      })
    const state = item.reported ? 'Reported done · Awaiting review' : 'Open'
    return h(doc, 'div', 'obs-section', {}, [
      h(doc, 'strong', '', {}, [item.text]),
      help(state + ' · Until ' + expiry),
      button,
    ])
  }
  function draw(team: TeamWork) {
    assign(team)
    target.hidden = !target.childElementCount
    invitation.hidden = !!source
    const sent = source ? team.sent.filter((t) => t.id === source.id) : team.sent
    assignments.replaceChildren(title('Sent'), ...sent.map((t) => row(t, true)))
    if (!sent.length)
      assignments.append(help('No tasks sent. Open a synced capture with a checklist to assign a task.'))
    if (source) return
    assignments.append(title('Assigned to me'), ...team.received.map((t) => row(t, false)))
    if (!team.received.length) assignments.append(help('No active tasks. Refresh after your teammate assigns one.'))
    const generate = fpButton(doc, { label: 'Get receiving code', block: true })
    const cancel = fpButton(doc, { label: 'Cancel code', block: true, kind: 'text' })
    const result = h(doc, 'div', 'obs-section')
    generate.onclick = () =>
      void refresh(async () => {
        forgetCode()
        const { code, expires } = await task('/code', {})
        if (!current()) return ''
        const value = h(doc, 'input', 'fp-input-el', { readonly: '', 'aria-label': 'My receiving code' })
        value.value = code
        const copy = fpButton(doc, { label: 'Copy code', block: true })
        copy.onclick = async () => {
          if (!current() || !value.isConnected || Date.now() >= expires) return
          value.select()
          try {
            await doc.defaultView!.navigator.clipboard.writeText(code)
            status.textContent = 'Copied.'
          } catch {
            status.textContent = 'Select the code to copy it.'
          }
        }
        watchCode(h(doc, 'div', 'obs-section', {}, [h(doc, 'div', 'fp-input', {}, [value]), copy]), code, expires)
        return 'A new code replaces the previous one. Send it to one trusted teammate.'
      })
    cancel.onclick = () =>
      void refresh(async () => {
        await task('/cancel', {})
        forgetCode()
        return 'Any unused receiving code is off.'
      })
    if (retained) result.append(retained)
    invitation.replaceChildren(
      title('Receive a task'),
      help('The code works once for 10 minutes. It gives no access to your captures.'),
      generate,
      result,
      cancel,
    )
  }
  void refresh()
}
