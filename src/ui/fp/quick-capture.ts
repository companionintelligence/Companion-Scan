import { nativeDelivery, beginDelivery, checkDelivery, packetFor } from './observation-delivery.ts'
import type { FieldObservation } from '../../shared/field-observation.ts'
import type { HomeState } from './home.ts'
import { fpButton, setButtonBusy } from './button.ts'
import { fpField } from './field.ts'
import { h } from './dom.ts'
import { openPage } from './page.ts'
import { confirmSheet } from './confirm.ts'
import { showToast } from './toast.ts'
import { editObservation, visitChecklist } from './observation-checklist.ts'
import { asData, AUDIO_TYPES, cameraPhoto, canRecordVoice, markup, recordVoice, VIDEO_TYPES } from './observation-media.ts'
import { openBrief } from './observation-brief.ts'
import { openShare } from './observation-share.ts'
import { bindObservationScope, observationScope, privateRequest, readDraft, replaceDraft, sendDraft, type Draft, type ObservationScope } from './observation-store.ts'
import { openInbox } from './observation-inbox.ts'
import { scanARPlugin } from '../../ar/native-bridge.ts'
import { SERVER_PROBLEM_COPY } from './problem-copy.ts'
import './quick-capture.css'
import { fieldTeam } from './field-team.ts'

/** Opening a new form never creates a blank capture. Each change commits locally
 * before it can be sent, independently of any scan or reconstruction. */
export async function openQuickCapture(doc: Document, home: HomeState): Promise<void> {
  const scope = await observationScope()
  if (!scope.current()) throw Error('Check your sign-in before opening this inbox.')
  edit(doc, home, scope)
}

function edit(doc: Document, home: HomeState, scope: ObservationScope, initial?: Draft) {
  const now = Date.now()
  let row: Draft = initial ?? { data: { id: crypto.randomUUID(), capturedAt: now, updatedAt: now, title: 'Field note', checklist: [] } }
  let revision = initial?.data.updatedAt
  let delivery = initial?.delivery
  let writes = Promise.resolve()
  let dirty = false
  let converting = false
  let recording = false
  let stopMic: (() => void) | undefined
  let uploading = false
  let closed = false
  const active = () => !closed && scope.current()
  const status = h(doc, 'p', 'obs-state', { role: 'status' })
  const error = h(doc, 'p', 'obs-error', { role: 'alert' })
  const heading = h(doc, 'h1', 'fp-t-title', {}, ['Quick capture'])
  const controls = h(doc, 'div', 'obs-media-tools')
  const stage = h(doc, 'div', 'obs-stage')
  const sound = h(doc, 'div', 'obs-sound')
  const share = fpButton(doc, { label: 'Preview & share', icon: 'share-2', onClick: () => {
    if (active() && row.receivedAt && !dirty) openShare(doc, scope, row.data)
  } })
  const brief = fpButton(doc, { label: 'Visit brief', icon: 'file-text', onClick: () => {
    if (active() && row.receivedAt && !dirty) openBrief(doc, scope, row.data)
  } })
  const done = fpButton(doc, { label: 'Done', kind: 'primary', onClick: () => { void finish() } })
  const send = fpButton(doc, { label: 'Send', icon: 'cloud-upload', onClick: () => { void upload() } })
  const separate = fpButton(doc, { label: 'Keep my copy', icon: 'copy', onClick: () => { void keepCopy() } })
  const remove = fpButton(doc, { label: 'Remove local copy', kind: 'text', icon: 'trash-2', onClick: () => { void discard() } })
  const erase = fpButton(doc, { label: 'Delete from server and device', kind: 'text', icon: 'trash-2', onClick: () => { void eraseCopies() } })
  const team = fpButton(doc, { label: 'Assign a task', block: true, onClick: () => {
    if (active() && row.receivedAt && !dirty && scope.owner) fieldTeam(doc, scope, row.data)
  } })
  const startJob = fpButton(doc, { label:'Send in background', icon:'cloud-upload', onClick:()=>{ void transfer('start') } })
  const checkJob = fpButton(doc, { label:'Check delivery', onClick:()=>{ void transfer('check') } })
  const cancelJob = fpButton(doc, { label:'Stop send', onClick:()=>{ void transfer('cancel') } })
  function renderStatus() {
    team.hidden = !row.receivedAt || dirty || !scope.owner || !row.data.checklist.length
    team.disabled = converting || recording || uploading
    const empty = !dirty && revision === undefined
    status.textContent = recording ? 'Recording voice · 45 seconds max' : converting ? 'Preparing media…' :
      dirty ? 'Saving on this device…' : uploading ? 'Uploading…' :
      row.conflict ? 'Server copy changed or was deleted. Your edits stay here.' :
      row.receivedAt ? 'Received by server · ' + new Date(row.receivedAt).toLocaleTimeString() :
      row.delivery ? 'Saved here · Check delivery to confirm or retry' :
      row.queued ? 'Saved here · Waiting to send' : empty ? 'No room required' : 'Saved on this device'
    startJob.hidden = !scope.owner?.server.startsWith('https://') || !nativeDelivery() || !!row.receivedAt ||
      !!row.queued || !!row.conflict || row.baseUpdatedAt !== undefined || empty
    checkJob.hidden = cancelJob.hidden = !row.delivery
    startJob.disabled = cancelJob.disabled = checkJob.disabled = recording || uploading || converting || dirty
    for (const item of page.element.querySelectorAll<HTMLElement>('.fp-page-body > *:not(.obs-head)')) {
      item.inert = !!row.delivery || uploading
    }
    send.hidden = !!row.delivery || !scope.owner || !!row.receivedAt || empty || !!row.conflict
    separate.hidden = !row.conflict || dirty || uploading || recording || converting
    send.disabled = recording || uploading || converting
    share.disabled = brief.disabled = converting || recording
    photoBtn.disabled = videoBtn.disabled = filesBtn.disabled = chooseSound.disabled = converting || recording
    voice.disabled = converting || recording
    brief.hidden = share.hidden = !row.receivedAt || dirty
    erase.hidden = !row.receivedAt || dirty || uploading || recording || converting
    remove.hidden = empty || uploading || recording || converting || !!row.queued
    done.disabled = recording || converting
    inbox.disabled = recording || converting
  }

  /** Serialize exact drafts rather than reading the live form when storage resolves. */
  function persist(next: Draft): Promise<void> {
    row = next
    dirty = true
    error.textContent = ''
    renderStatus()
    writes = writes.then(async () => {
      if (!await replaceDraft(scope.key, next.data.id, revision, next, delivery)) throw Error('Conflict')
      revision = next.data.updatedAt
      delivery = next.delivery
      if (row === next) dirty = false
      renderStatus()
    }).catch(err => {
      if (row !== next) return
      status.textContent = 'Not saved'
      error.textContent = err?.message === 'Conflict' ? 'This draft changed in another tab. Reopen it from the inbox.' :
        'Could not save. Check free space and device storage permissions.'
    })
    return writes
  }
  function change(fields: Partial<FieldObservation>) {
    if (!active() || row.delivery) return
    const baseUpdatedAt = row.receivedAt ? row.data.updatedAt : row.baseUpdatedAt
    void persist({ data: editObservation(row.data, fields), baseUpdatedAt, ...(row.conflict && { conflict: true }) })
  }
  async function safeToLeave() {
    if (!active()) return true
    if (recording || converting) {
      error.textContent = 'Finish the recording or wait for the file first.'
      return false
    }
    await writes
    if (!dirty) return true
    return confirmSheet(doc, { title: 'Leave unsaved changes?', body: 'Storage did not confirm the latest change.', action: 'Leave', keep: 'Stay here' })
  }
  async function finish() {
    if (dirty) await persist(row)
    if (await safeToLeave()) page.close()
  }
  async function discard() {
    if (uploading || row.queued || !active() || !await confirmSheet(doc, {
      title: 'Remove this local copy?', body: 'Unsynced changes are lost. A copy already sent stays on the server.', action: 'Remove local copy',
    })) return
    await writes
    if (!active()) return
    const removed = await replaceDraft(scope.key, row.data.id, revision).catch(() => false)
    if (removed) page.close()
    else error.textContent = 'Could not remove this copy. Reopen the inbox.'
  }
  async function keepCopy() {
    if (!active() || dirty || !row.conflict) return
    const { id, title, updatedAt } = row.data
    const data = editObservation(row.data, { id: crypto.randomUUID(), title: title.slice(0, 167) + ' · local copy' })
    page.element.inert = true
    try {
      if (!await replaceDraft(scope.key, id, updatedAt, { data })) throw Error('Changed')
      if (!active()) return
      page.close()
      openInbox(doc, scope, draft => edit(doc, home, scope, draft))
    } catch {
      error.textContent = 'Could not separate the copies. Check device storage and reopen the inbox.'
    } finally { page.element.inert = false }
  }
  async function eraseCopies() {
    const saved = row
    if (!saved.receivedAt || uploading || dirty || !active() || !await confirmSheet(doc, {
      title: 'Delete this capture?', body: 'Removes the server copy and this local copy and turns off any public link. Copies saved elsewhere remain.', action: 'Delete capture',
    })) return
    if (!active() || row !== saved) return
    // Lock input until the server acknowledges the exact revision. A newer copy
    // in another tab or on another device must survive either deletion attempt.
    page.element.inert = true
    try {
      const { id, updatedAt } = saved.data
      const response = await privateRequest(scope, '/' + id + '?updatedAt=' + updatedAt, 'DELETE')
      if (!response.ok || (await response.json()).deleted !== true) throw Error('Not deleted')
      if (await replaceDraft(scope.key, id, updatedAt)) page.close()
      else error.textContent = 'Server copy removed. The local copy changed. Reopen the inbox.'
    } catch {
      error.textContent = 'Delete not confirmed. Check the connection and latest server copy.'
    } finally { page.element.inert = false }
  }
  async function transfer(action: 'start' | 'check' | 'cancel') {
    if (!scope.owner || !active() || dirty || uploading || recording || converting) return
    if (action === 'start' && !await confirmSheet(doc, {
      title:'Send after leaving Scan?',
      body:'This device can try for up to 10 minutes in the background. This sends the new capture and notes to '+
        scope.owner.server+'. One at a time, up to 4 MB. Reopen this capture to confirm delivery.',
      action:'Allow one send', keep:'Keep local',
    })) return
    if (!active() || uploading || dirty) return
    uploading=true
    error.textContent=''
    renderStatus()
    try {
      if (action==='start') {
        const original=row
        const packet=await packetFor(row)
        if (!active() || row!==original) return
        const pending={data:row.data,queued:true,delivery:packet.fingerprint}
        await persist(pending)
        if (!dirty && active() && row===pending) await beginDelivery(scope,pending,packet.body)
      } else {
        const next=await checkDelivery(scope,row,action==='cancel')
        if (active() && next!==row) await persist(next)
        else if (active()) error.textContent='Still waiting. Check again later or stop the send.'
      }
    } catch {
      if (active()) error.textContent=row.delivery ? 'Delivery unconfirmed. Reconnect and check before retrying.' :
        'Use Send for larger files or if background delivery is unavailable.'
    } finally {
      uploading=false
      if(active()) renderStatus()
    }
  }

  async function upload() {
    if (!scope.owner || !active() || row.delivery || uploading || recording || converting) return
    const id = row.data.id
    uploading = true
    setButtonBusy(doc, send, 'Sending')
    const queued = { data: row.data, baseUpdatedAt: row.baseUpdatedAt, queued: true }
    try {
      await persist(queued)
      if (dirty || row !== queued || !active()) return
      await sendDraft(scope, id)
      const latest = await readDraft(scope.key, id)
      if (row !== queued || !latest || latest.data.updatedAt !== queued.data.updatedAt || !active()) return
      row = latest
      if (!row.receivedAt && !row.conflict && !row.queued) error.textContent = 'Server could not accept this capture. Check file type and size.'
    } catch {
      if (row === queued) error.textContent = 'Check the connection or sign in again. Reopen the inbox to check delivery.'
    } finally {
      setButtonBusy(doc, send, null)
      uploading = false
      renderStatus()
    }
  }

  const inbox = fpButton(doc, { label: 'Inbox', icon: 'notebook-pen', kind: 'text', onClick: async () => {
    await writes
    if (!active() || dirty) return
    page.close()
    openInbox(doc, scope, draft => edit(doc, home, scope, draft))
  } })
  const title = fpField(doc, { label: 'Title', value: row.data.title === 'Field note' ? '' : row.data.title, placeholder: 'e.g. Sink supply line' })
  title.input.maxLength = 180
  title.input.oninput = () => change({ title: title.input.value.trim() || 'Field note' })
  const note = h(doc, 'textarea', '', { rows: '2', maxlength: '4000', placeholder: 'What should someone notice?' })
  note.value = row.data.note ?? ''
  note.oninput = () => change({ note: note.value })
  const room = fpField(doc, { label: 'Room (optional)', value: row.data.room, placeholder: 'e.g. Kitchen' })
  const project = fpField(doc, { label: 'Place (optional)', value: row.data.project, placeholder: 'Unfiled' })
  for (const field of [room, project]) field.input.maxLength = 180
  const rooms = h(doc, 'datalist', '', { id: 'quick-room-options' })
  for (const r of home.model?.rooms ?? []) if (r.name) rooms.append(h(doc, 'option', '', { value: r.name }))
  room.input.setAttribute('list', rooms.id)
  const fileHere = fpButton(doc, { label: 'Use ' + home.placeName, kind: 'text', icon: 'map-pin', onClick: () => {
    project.input.value = home.placeName.slice(0, 180)
    change({ project: project.input.value })
    room.input.focus()
  } })
  fileHere.hidden = !home.model?.projectId
  room.input.oninput = () => change({ room: room.input.value.trim() || undefined })
  project.input.oninput = () => change({ project: project.input.value.trim() || undefined })
  const tasks = visitChecklist(doc, () => row.data, checklist => change({ checklist }))
  const voice = fpButton(doc, { label: 'Voice', icon: 'mic', onClick: () => { void toggleVoice() } })
  const audioFile = picker('audio', AUDIO_TYPES.join(','))
  async function prepare(kind: 'photo' | 'audio' | 'video', file: Blob) {
    if (!active() || converting) return
    converting = true
    renderStatus()
    try {
      const data = kind === 'photo' ? await cameraPhoto(doc, file as File) : await asData(file, kind)
      if (!active()) return
      change(kind === 'audio' ? { audio: data } : { media: data })
      drawMedia()
    } catch (e) { error.textContent = e instanceof Error ? e.message : 'Could not read that file.' }
    finally { converting = false; renderStatus() }
  }
  function picker(kind: 'photo' | 'audio' | 'video', accept: string, capture = false) {
    const input = h(doc, 'input', '', { type: 'file', accept, hidden: '', 'data-obs': kind })
    if (capture) input.setAttribute('capture', 'environment')
    input.onchange = () => {
      const file = input.files?.[0]
      input.value = ''
      if (file) void prepare(kind, file)
    }
    return input
  }
  const photos = 'image/jpeg,image/png,image/webp,image/heic,image/heif'
  const photo = picker('photo', photos, true)
  const video = picker('video', VIDEO_TYPES.join(','), true)
  const library = picker('photo', photos + ',' + VIDEO_TYPES.join(','))
  library.onchange = () => {
    const file = library.files?.[0]
    library.value = ''
    if (file) void prepare(file.type.startsWith('video/') ? 'video' : 'photo', file)
  }
  library.dataset.obs = 'library'
  const files = h(doc, 'div', '', { hidden: '' }, [photo, video, library, audioFile])
  async function toggleVoice() {
    if (recording) { stopMic?.(); return }
    if (!canRecordVoice()) { audioFile.click(); return }
    recording = true
    error.textContent = ''
    voice.disabled = true
    renderStatus()
    const stopped = () => {
      recording = false
      stopMic = undefined
      voice.disabled = false
      drawMedia()
      renderStatus()
    }
    const failed = (reason?: unknown) => {
      stopped()
      // Refused in a phone app: only the phone's own settings turn it back on.
      const app = scanARPlugin()
      if (!app?.openSettings || (reason as Error | undefined)?.name !== 'NotAllowedError') {
        error.textContent = 'Microphone unavailable. Choose an audio file instead.'
        return
      }
      error.replaceChildren('Companion Scan can\'t use the microphone. Allow it in Settings, or choose an audio file instead.',
        fpButton(doc, { label: SERVER_PROBLEM_COPY.openSettings, kind: 'text', onClick: () => {
          app.openSettings!().catch(() => { error.textContent = 'Microphone unavailable. Choose an audio file instead.' })
        } }))
    }
    try {
      stopMic = await recordVoice(() => active() && !doc.hidden, blob => {
        stopped()
        void prepare('audio', blob)
      }, failed)
      if (!active() || doc.hidden) { stopMic(); return }
      voice.disabled = false
      drawMedia()
    } catch (reason) { failed(reason) }
  }
  const chooseSound = fpButton(doc, { label: 'Add audio file', kind: 'text', onClick: () => audioFile.click() })
  const photoBtn = fpButton(doc, { label: 'Photo', icon: 'camera', onClick: () => photo.click() })
  const videoBtn = fpButton(doc, { label: 'Video', icon: 'video', onClick: () => video.click() })
  const filesBtn = fpButton(doc, { label: 'Import', icon: 'images', onClick: () => library.click() })
  const stopVoice = fpButton(doc, { label: 'Stop voice', kind: 'primary', onClick: () => stopMic?.() })
  function drawMedia() {
    const { media, audio, marks } = row.data
    stage.replaceChildren()
    sound.replaceChildren()
    if (media) {
      stage.append(media.startsWith('data:image/jpeg;base64,')
        ? markup(doc, media, marks ?? [], marks => change({ marks }))
        : h(doc, 'video', '', { src: media, controls: '', playsinline: '', preload: 'metadata' }))
      stage.append(fpButton(doc, { label: 'Remove media', kind: 'text', onClick: async () => {
        if (!await confirmSheet(doc, { title: 'Remove the photo or video?', body: 'Marks will be removed and checklist items reopened.', action: 'Remove' })) return
        change({ media: undefined })
        drawMedia()
      } }))
    }
    if (audio) sound.append(h(doc, 'audio', '', { src: audio, controls: '', preload: 'metadata' }),
      fpButton(doc, { label: 'Remove voice', kind: 'text', onClick: () => { change({ audio: undefined }); drawMedia() } }))
    controls.replaceChildren(...(recording ? [stopVoice] : [...(!media ? [photoBtn, videoBtn, filesBtn] : []), ...(!audio ? [voice] : [])]))
    chooseSound.hidden = !!audio || recording
    tasks.refresh()
  }
  const leave = () => { page.close() }
  const pause = () => {
    if (doc.hidden) stopMic?.()
    else if (!scope.current()) leave()
  }
  const page = openPage(doc, {
    back: { label: 'Home' }, heading, className: 'fp-observation', ask: safeToLeave,
    body: [
      h(doc, 'div', 'obs-head', {}, [heading, inbox]), files, controls, stage, sound,
      title.element, h(doc, 'label', 'fp-field', {}, [h(doc, 'span', 'fp-field-label', {}, ['Note']), note]),
      h(doc, 'details', 'obs-details', {}, [
        h(doc, 'summary', '', {}, ['File in a room']), project.element, fileHere, room.element, rooms,
        h(doc, 'p', 'fp-field-help', {}, ['Labels help you find this capture. Place access stays separate.']),
      ]),
      tasks.element, team,
      h(doc, 'div', 'obs-section', {}, [h(doc, 'h2', 'fp-t-heading', {}, ['Storage']),
        h(doc, 'p', 'fp-field-help', {}, [scope.owner
          ? 'Send uploads this capture, including recordings and notes, to ' + scope.owner.server + '. Changes stay here until you send again. Existing links still show the last sent copy.'
          : 'Local inbox only. It stays separate from signed-in accounts. Sign in before capturing to sync.']),
        h(doc, 'p', 'fp-field-help', {}, ['One photo or short video (12 MB) and one voice clip (2 MB).']), chooseSound, startJob, remove, erase]),
    ],
    pinned: [error, status, h(doc, 'div', 'obs-bottom', {}, [send, checkJob, cancelJob, separate, brief, share, done])],
    onClose() {
      closed = true
      stopMic?.()
      doc.removeEventListener('visibilitychange', pause)
      unbind()
      if (dirty) void writes.then(() => { if (dirty) showToast(doc, { kind: 'err', message: 'The last edit could not be stored.' }) })
    },
  })
  doc.addEventListener('visibilitychange', pause)
  const unbind = bindObservationScope(doc, scope, leave)
  drawMedia()
  renderStatus()
}
