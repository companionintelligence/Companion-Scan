import { Vector3, type Camera } from 'three'
import { offerLocalMask } from './local-mask.ts'
import { offerMask } from './scene-mask-review.ts'
import {
  SCENE_RELATIONS,
  type SceneGraph,
  type SceneGraphNode,
  type SceneGraphPatch,
  type SceneObservation,
  type SceneRelationKind,
} from '../world/scene-graph.ts'
import type { Vec3, WorldProject } from '../world/types.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { SESSION_ID_RE } from '../shared/session-id.ts'
import { isMaskEngine, maskEngineName } from '../shared/mask-engines.ts'
import { failureText } from '../ui/fp/failure-text.ts'
import { displayOverlay, overlayIntent, savedOverlays, type OverlayDraft } from './scene-overlay.ts'
import { canAlign, sameSpace, startSceneAR } from './scene-ar.ts'
import type { SceneVpsConfig } from './scene-vps.ts'

interface ScenePanelOptions {
  world: () => WorldProject | null
  ownerLink: () => boolean
  /** Why Publish to Memory isn't this page's to press, or null when it is (`publishRefusal` in ./place-role.ts). */
  publishRefusal: () => string | null
  url: (path: string) => string
  focus: (position: Vec3) => void
  visible: (scanId: string) => boolean
  reveal: () => void
}

type Action<T> = T extends unknown ? Omit<T, 'expectedRevision' | 'expectedVersion'> : never
const confirmed = (n: SceneGraphNode) => !n.reviewRequired && !n.stale && !n.temporal
const at = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById('sa-' + id) as T
const input = (id: string) => at<HTMLInputElement>(id)
const select = (id: string) => at<HTMLSelectElement>(id)
const button = (id: string) => at<HTMLButtonElement>(id)
const form = (id: string) => at<HTMLFormElement>(id)
const request = () => at<HTMLTextAreaElement>('request')

/** Draw only pixels from the frame the detector actually saw. Bounds include the last pixel. */
async function sourceCanvas(
  url: string,
  view: NonNullable<SceneObservation['sourceView']>,
  number: number,
  signal: AbortSignal,
  onPhoto?: (photo: ImageData, point: { x: number; y: number }) => void,
) {
  const response = await fetch(url, { signal, referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' })
  if (!response.ok || !crypto.subtle) return null
  const bytes = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
  if (signal.aborted || hash !== view.imageSha256.toLowerCase()) return null
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))
  try {
    const [x, y, right, bottom] = view.bboxPx
    if (
      signal.aborted ||
      view.bboxPx.length !== 4 ||
      !view.bboxPx.every(Number.isInteger) ||
      x < 0 ||
      y < 0 ||
      right < x ||
      bottom < y ||
      right >= image.width ||
      bottom >= image.height
    )
      return null
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 800 / Math.max(image.width, image.height))
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    if (!import.meta.env?.VITE_DISABLE_PWA) onPhoto?.(ctx.getImageData(0, 0, canvas.width, canvas.height), {
      x: (x + right + 1) / (2 * image.width), y: (y + bottom + 1) / (2 * image.height),
    })
    const size = Math.max(10, canvas.width / 19)
    const label = '#' + number
    ctx.font = 'bold ' + size + 'px sans-serif'
    const width = ctx.measureText(label).width + size / 2
    const left = Math.min(x * scale, canvas.width - width)
    const top = Math.max(0, y * scale - size * 1.35)
    ctx.lineWidth = Math.max(2, size / 8)
    ctx.strokeStyle = ctx.fillStyle = '#ffcf81'
    ctx.strokeRect(x * scale, y * scale, (right - x + 1) * scale, (bottom - y + 1) * scale)
    ctx.fillRect(left, top, width, size * 1.35)
    ctx.fillStyle = '#072531'
    ctx.fillText(label, left + size / 4, top + size)
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', 'Source frame for object ' + label)
    return canvas
  } finally {
    image.close()
  }
}

export function mountSceneAuthoring(options: ScenePanelOptions) {
  const panel = document.getElementById('scene-authoring') as HTMLDetailsElement
  const layer = at('layer'),
    controls = at<HTMLFieldSetElement>('controls')
  let graph: SceneGraph | null = null
  let slug = '',
    selectedId = '',
    generation = 0,
    active = false
  let saving = false,
    outdated = false,
    arAvailable = false
  const drafts = new Set<string>()
  let preview: OverlayDraft | null = null
  let controller: AbortController | null = null
  let arSession: XRSession | null = null
  let timer: number | undefined
  let pendingRevision = 0
  const scanFor = (id: string) => options.world()?.scans.find((scan) => scan.scanId === id)
  let closeSource: (() => void) | null = null
  let targets: { node: SceneGraphNode; position: Vec3; el: HTMLElement; marker: boolean }[] = []
  const open = () => active && panel.open
  const selected = () => graph?.nodes.find((n) => n.id === selectedId)
  const unsaved = () => saving || drafts.size > 0
  const message = (text: string, error = false) => {
    at('message').textContent = text
    at('message').dataset.error = String(error)
  }
  /**
   * Publish to Memory is the Place owner's. Anyone else sees it greyed, with why beside it, so they aren't asked to
   * confirm a publish the server refuses. The owner's button and question are as they were.
   */
  const drawPublish = () => {
    const why = options.publishRefusal()
    button('publish').disabled = why !== null
    for (const one of at('evidence').querySelectorAll<HTMLButtonElement>('[data-publish-one]')) one.disabled = why !== null
    at('publish-note').textContent = why ?? ''
    at('publish-note').hidden = why === null
    return why
  }
  const endpoint = () => options.url('/worlds/' + encodeURIComponent(slug) + '/scene-graph')
  const textOf = (node: SceneGraphNode, i: number) => '#' + (i + 1) + ' ' + node.label
  const nodeList = (nodes: SceneGraphNode[], include: (n: SceneGraphNode) => boolean) =>
    nodes.flatMap((n, i) => (include(n) ? [new Option(textOf(n, i), n.id)] : []))
  const resetDraft = () => {
    drafts.clear()
    preview = null
    at('draft').hidden = true
    button('save').disabled = true
    button('discard').hidden = true
  }
  const discard = () => !saving && (!drafts.size || window.confirm('Discard the unsaved spatial draft?'))

  function draw() {
    targets = []
    layer.replaceChildren()
    if (!graph || outdated) return
    if (open() && input('numbers').checked) {
      graph.nodes.forEach((node, i) => {
        if (node.stale) return
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'sa-marker' + (node.reviewRequired ? ' sa-candidate' : '')
        el.textContent = String(i + 1)
        el.title = textOf(node, i)
        el.setAttribute('aria-label', 'Select ' + el.title)
        el.setAttribute('aria-pressed', String(node.id === selectedId))
        el.onclick = () => choose(node.id, true)
        targets.push({ node, el, position: node.position, marker: true })
      })
      targets.sort((a, b) => Number(b.node.id === selectedId) - Number(a.node.id === selectedId))
    }
    const rows = savedOverlays(graph)
    const node = selected()
    if (open() && preview && node) rows.push(displayOverlay(node, preview))
    for (const row of rows) {
      const el = document.createElement('div')
      el.className = 'sa-display' + (row.preview ? ' sa-preview' : '')
      el.dataset.nodeId = row.node.id
      const title = document.createElement('strong')
      title.textContent = row.title
      el.append(title)
      if (row.detail) {
        const detail = document.createElement('small')
        detail.textContent = row.detail
        el.append(detail)
      }
      targets.push({ node: row.node, position: row.position, el, marker: false })
    }
    layer.replaceChildren(...targets.map((t) => t.el))
  }

  const vector = new Vector3()
  function frame(camera: Camera) {
    if (!targets.length) return
    const w = layer.clientWidth,
      h = layer.clientHeight
    const occupied = new Map<string, { x: number; y: number }>()
    const crowded = (x: number, y: number) => {
      const col = Math.floor(x / 32), row = Math.floor(y / 32)
      for (let i = col - 1; i <= col + 1; i++) {
        for (let j = row - 1; j <= row + 1; j++) {
          const point = occupied.get(i + ',' + j)
          if (point && Math.hypot(point.x - x, point.y - y) < 32) return true
        }
      }
      occupied.set(col + ',' + row, { x, y })
      return false
    }
    for (const { node, el, position, marker } of targets) {
      vector.copy(position).project(camera)
      const x = Math.round(((1 + vector.x) * w) / 2),
        y = Math.round(((1 - vector.y) * h) / 2)
      const hide =
        !(w && h && x >= 0 && y >= 0 && x < w && y < h && Math.abs(vector.z) < 1) ||
        !node.observations.some((o) => options.visible(o.scanId)) ||
        (marker && crowded(x, y))
      if (el.hidden !== hide) el.hidden = hide
      if (hide) continue
      // On a phone the sheet can leave too little room above the numbered point.
      // Move the copy to its side so the numbered target stays visible and tappable.
      let pixelX = x, pixelY = y
      if (!marker) {
        const half = el.offsetWidth / 2
        const tall = el.offsetHeight
        if (y < tall + 26) pixelX += (x < w / 2 ? 1 : -1) * (half + 20)
        pixelX = Math.max(half + 4, Math.min(w - half - 4, pixelX))
        pixelY = Math.max(tall / 2 + 7, y - tall / 2 - 11)
      }
      const transform = 'translate(' + pixelX + 'px,' + pixelY + 'px)'
      if (el.style.transform !== transform) el.style.transform = transform
    }
  }

  function entry(id: string, text: string, removeId?: string) {
    const row = document.createElement('div')
    row.className = 'sa-entry'
    row.textContent = text
    if (removeId) {
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.textContent = 'Remove'
      remove.setAttribute('aria-label', 'Remove ' + text)
      remove.onclick = () => {
        if (discard()) void send({ op: 'remove', id: removeId })
      }
      row.append(remove)
    }
    at(id).append(row)
  }

  function updateAr() {
    const first = graph?.nodes.find((n) => n.id === select('first').value)
    const second = graph?.nodes.find((n) => n.id === select('second').value)
    const overlays = graph ? savedOverlays(graph) : []
    const issue = !arAvailable
      ? 'Use a browser with immersive AR and hit testing.'
      : !overlays.length
        ? 'Save an overlay before starting AR.'
        : !first || !second || !canAlign(first, second)
          ? 'Choose two confirmed fixed landmarks at least 1 m apart in the same scene.'
          : !overlays.some((row) => sameSpace(first, row.node) && sameSpace(second, row.node))
            ? 'Choose landmarks in the same space as a saved overlay.'
            : ''
    at('ar-help').textContent =
      issue || 'Aim at the center of each landmark and tap. This alignment is approximate and ends with the session.'
    button('ar').disabled = !!issue || outdated
    const node = selected()
    const config = node && vpsConfig(node)
    const vpsIssue = !arAvailable
      ? 'Requires WebXR with raw camera access.'
      : !options.ownerLink()
        ? 'Open this Place with an owner link.'
        : !config
          ? 'Select a confirmed object from a metric capture session.'
          : !node || !overlays.some((row) => sameSpace(node, row.node))
            ? 'Save an overlay in this scan first.'
            : ''
    at('vps-help').textContent = vpsIssue || 'In AR, tap to send a pair. Tap again to retry.'
    button('vps').disabled = !!vpsIssue || outdated
  }

  function vpsConfig(node: SceneGraphNode): SceneVpsConfig | null {
    const observation = node.observations[0]
    if (!graph || !options.ownerLink() || !confirmed(node) || !observation?.metric || observation.stale) return null
    const scan = scanFor(observation.scanId)
    if (
      !scan?.sessionId ||
      !SESSION_ID_RE.test(scan.sessionId) ||
      !Array.isArray(scan.localToWorld) ||
      scan.localToWorld.length !== 16 ||
      !scan.localToWorld.every(Number.isFinite)
    )
      return null
    return {
      scanId: scan.scanId,
      version: graph.version,
      scanToScene: [...scan.localToWorld],
      graphUrl: endpoint(),
      url: options.url(
        '/worlds/' + encodeURIComponent(slug) + '/scans/' + encodeURIComponent(scan.scanId) + '/localize',
      ),
    }
  }

  function offerSource(o: SceneObservation, number: number, container = at('evidence')) {
    const session = scanFor(o.scanId)?.sessionId
    const view = o.sourceView
    if (
      !session ||
      !SESSION_ID_RE.test(session) ||
      !view ||
      !/^kf-\d{5}\.jpg$/.test(view.file) ||
      !/^[0-9a-f]{64}$/i.test(view.imageSha256)
    )
      return
    const show = document.createElement('button')
    show.type = 'button'
    show.textContent = 'Show frame #' + number
    const output = document.createElement('div')
    output.setAttribute('aria-live', 'polite')
    const source = view.support?.source ?? o.source
    const indoorMask = isMaskEngine(source) && source !== 'megadetector-sam2'
    if (view.support) {
      const { views, samples, coverage } = view.support
      const evidence = document.createElement('p')
      const model = indoorMask ? maskEngineName(source) + ' · ' : ''
      evidence.textContent = `${model}${views} photo${views === 1 ? '' : 's'} · best view has ${samples.toLocaleString()} depth samples (${Math.round(100 * coverage)}% coverage)`
      container.append(evidence)
    }
    container.append(show, output)
    show.onclick = async () => {
      const hide = show.getAttribute('aria-expanded') === 'true'
      closeSource?.()
      if (hide) return
      const abort = new AbortController()
      closeSource = () => {
        abort.abort()
        for (const canvas of output.querySelectorAll('canvas')) canvas.width = 0
        output.replaceChildren()
        show.setAttribute('aria-expanded', 'false')
        show.textContent = 'Show frame #' + number
        closeSource = null
      }
      show.textContent = 'Hide frame'
      show.setAttribute('aria-expanded', 'true')
      output.textContent = 'Verifying frame…'
      const url = options.url(
        '/sessions/' + encodeURIComponent(session) + '/keyframes/' + encodeURIComponent(view.file),
      )
      const canvas = await sourceCanvas(url, view, number, abort.signal, (photo, point) => {
        void offerLocalMask(output, photo, point, abort.signal)
      }).catch(() => null)
      if (abort.signal.aborted) return
      output.replaceChildren(canvas ?? 'Frame unavailable or could not be verified.')
      if (canvas) {
        if (view.support && !o.stale && indoorMask) {
          const masks = options.url('/sessions/' + encodeURIComponent(session) + '/grounded-sam2.json')
          offerMask(output, canvas, masks, session, o.scanId, view, abort.signal, joined =>
            sourceCanvas(options.url('/sessions/' + encodeURIComponent(session) + '/keyframes/' +
              encodeURIComponent(joined.file)), joined, number, abort.signal))
        }
        canvas.scrollIntoView({ block: 'nearest' })
      }
    }
  }

  function render() {
    closeSource?.()
    resetDraft()
    const nodes = graph?.nodes ?? []
    const n = selected() ?? nodes[0]
    controls.hidden = !n
    at('comparison')?.remove()
    for (const id of ['evidence', 'history', 'saved', 'relations', 'draft']) at(id).replaceChildren()
    for (const id of ['review', 'compose', 'state', 'link']) form(id).reset()
    for (const id of ['object', 'identity', 'first', 'second', 'to']) select(id).replaceChildren()
    request().placeholder = ''
    at('status').textContent = ''
    if (!n || !graph) {
      draw()
      return
    }
    selectedId = n.id
    select('object').replaceChildren(
      ...nodes.map((item, i) => new Option(textOf(item, i) + (item.reviewRequired ? ' · review' : ''), item.id)),
    )
    select('object').value = n.id
    const current = confirmed(n)
    at('status').textContent = n.stale
      ? 'Placement changed'
      : n.temporal
        ? 'Temporary sighting'
        : current
          ? 'Confirmed'
          : 'Needs review'
    at('status').dataset.confirmed = String(current)
    button('focus').disabled = n.stale
    for (const [i, o] of n.observations.entries()) {
      const confidence = o.confidence == null ? '' : ' · ' + Math.round(o.confidence * 100) + '%'
      const row = document.createElement('div')
      row.className = 'sa-observation'
      const heading = document.createElement('strong')
      heading.textContent = 'Observation ' + (i + 1) + ' · ' + o.source + confidence
      const position = document.createElement('p')
      position.textContent = o.stale ? 'Placement changed' : o.metric
        ? 'XYZ · ' + [o.position.x, o.position.y, o.position.z].map(v => v.toFixed(2)).join(' / ') + ' m'
        : 'No metric position'
      const provenance = document.createElement('small')
      provenance.textContent = o.scanId + ' · ' + o.objectId
      row.append(heading, position, provenance)
      at('evidence').append(row)
      offerSource(o, nodes.indexOf(n) + 1, row)
      if (current && n.thingId && !o.stale) {
        const choice = document.createElement('details')
        const title = document.createElement('summary')
        title.textContent = 'Publish just this observation'
        choice.append(title)
        function field(name: string) {
          const label = document.createElement('label')
          const value = document.createElement('input')
          value.type = 'text'
          value.maxLength = 140
          value.autocomplete = 'off'
          label.append(name,value)
          choice.append(label)
          return value
        }
        const alias = field('Also called (optional)')
        const room = field('Room at capture (optional)')
        const spatial = document.createElement('input')
        spatial.type = 'checkbox'
        if (o.metric && o.placed) {
          const label = document.createElement('label')
          label.append(spatial, n.earthPosition && n.observations.length === 1
            ? 'Include scene and map coordinates' : 'Include scene coordinates')
          choice.append(label)
        }
        const one = document.createElement('button')
        one.type = 'button'
        one.dataset.publishOne = ''
        one.disabled = options.publishRefusal() !== null
        one.textContent = 'Review and publish'
        one.onclick = () => {
          if (drawPublish() !== null || !n.thingId) return
          const observation = {
            thingId:n.thingId, scanId:o.scanId, objectId:o.objectId, alias:alias.value.trim(), room:room.value.trim(),
            spatial:spatial.checked,
          }
          const names = [n.label,observation.alias,observation.room].filter(Boolean).join(' · ')
          const location = observation.spatial ? 'Include the selected coordinates.' : 'No coordinates.'
          if (window.confirm('Publish to the connected Companion Memory account?\n' + names + '\n' +
            'One observation with its object and scan IDs, source, capture time and confidence. ' + location +
            ' No images, other observations or camera sightings. This is a separate Place. Existing Place recipients keep their current access.')) {
            void publish(observation)
          }
        }
        choice.append(one)
        row.append(choice)
      }
      if (o.canSplit) {
        const split = document.createElement('button')
        split.type = 'button'
        split.dataset.edit = ''
        split.textContent = 'Split off observation ' + (i + 1)
        split.onclick = () => void send({ op: 'split', id: n.id, scanId: o.scanId, objectId: o.objectId })
        row.append(split)
      }
    }
    if (n.thingId) entry('evidence', 'Place ID · ' + n.thingId)
    if (n.observations.some(o => o.canSplit)) {
      const hint = document.createElement('p')
      hint.textContent = 'Different objects? Split a source observation to review it separately. Link it back to undo.'
      at('evidence').prepend(hint)
    }
    if (n.earthPosition && !n.stale) {
      const { lat, lng, approximate, placementAccuracyM } = n.earthPosition
      const accuracy = placementAccuracyM === null ? '' : ' · placement ±' + placementAccuracyM.toFixed(1) + ' m'
      entry(
        'evidence',
        (approximate ? 'Approximate location · ' : 'Location · ') + lat.toFixed(7) + ', ' + lng.toFixed(7) + accuracy,
      )
    }
    form('review').hidden = !n.reviewRequired || n.stale || n.temporal
    input('name').value = n.label
    input('name').disabled = false
    select('identity').replaceChildren(new Option('New object', ''), ...nodeList(nodes, confirmed))
    button('confirm').textContent = 'Confirm object'
    at('tools').hidden = !current && !n.stale
    form('compose').hidden = !current || !n.observations[0]?.metric
    form('state').hidden = !current
    if (current && form('compose').hidden) entry('saved', 'Overlays require a metric scan.')
    request().placeholder = 'Put a floating dashboard above this ' + n.label
    for (const a of graph.annotations.filter((a) => a.nodeId === n.id))
      entry('saved', a.title + ' · ' + (a.stale ? 'stale' : a.kind), a.id)
    for (const item of n.history.slice().reverse()) {
      entry(
        'history',
        [
          item.key + ' · ' + item.value,
          item.stale ? 'Earlier placement' : '',
          item.evidence,
          new Date(item.observedAt).toLocaleString(),
        ]
          .filter(Boolean)
          .join(' · '),
      )
    }
    const names = new Map(nodes.map((o, i) => [o.id, textOf(o, i)]))
    for (const e of graph.relations.filter((e) => e.from === n.id || e.to === n.id)) {
      const info = [names.get(e.from), e.relation, names.get(e.to)].join(' ')
      const suffix = e.stale
        ? ' · needs review'
        : e.distanceM === null
          ? ''
          : ' · ' + e.distanceM.toFixed(2) + ' m apart'
      entry('relations', info + suffix + ' · ' + e.evidence, e.id)
    }
    const others = nodeList(nodes, (o) => o.id !== n.id && confirmed(o))
    form('link').hidden = !current || !others.length
    if (!others.length && current) entry('relations', 'Confirm another object to connect them.')
    select('to').replaceChildren(...others)
    const eligible = (node: SceneGraphNode) => confirmed(node) && node.observations[0]?.metric
    select('first').replaceChildren(...nodeList(nodes, eligible))
    if (eligible(n)) select('first').value = n.id
    selectSecond()
    draw()
  }

  function choose(id: string, reveal = false) {
    if (!graph || !graph.nodes.some((n) => n.id === id)) return false
    if (id !== selectedId) {
      if (!discard()) {
        select('object').value = selectedId
        return true
      }
      selectedId = id
      render()
      message('Selected ' + selected()?.label)
    }
    if (reveal) {
      options.reveal()
      panel.scrollIntoView({ block: 'nearest' })
    }
    return true
  }

  function stale() {
    closeSource?.()
    outdated = true
    preview = null
    controls.disabled = true
    void arSession?.end().catch(() => {})
    draw()
    message('Scene changed. Refresh and review before saving.', true)
  }

  async function refresh(force = false) {
    if (!slug || controller || (!force && !open() && !graph?.annotations.length)) return
    const activeRequest = (controller = new AbortController())
    const { signal } = activeRequest
    if (!graph) message('Reading the scene…')
    try {
      const response = await fetch(endpoint(), { signal, cache: 'no-store' })
      if (!response.ok)
        throw new Error(
          response.status === 403 || response.status === 401
            ? await failureText(response.status, 'This link cannot read the scene.')
            : 'Scene unavailable. Try Refresh.',
        )
      const result = (await response.json()) as SceneGraph
      if (signal.aborted) return
      if (!Array.isArray(result.nodes) || result.frame !== 'scene')
        throw new Error('Update the Scan server to use spatial authoring.')
      if (!force && result.version === graph?.version) return
      if (drafts.size && result.version !== graph?.version) {
        stale()
        return
      }
      if (drafts.size) return
      if (arSession && result.version !== graph?.version) void arSession.end().catch(() => {})
      graph = result
      outdated = false
      controls.disabled = false
      render()
      message(
        result.nodes.length
          ? result.nodes.length + ' objects · select a number in the scene.'
          : 'No tagged objects yet. Process a scan first.',
      )
    } catch (e) {
      const why = e instanceof Error && !(e instanceof TypeError) ? e.message : await failureText(0, 'Cannot reach Scan. Try Refresh.')
      if (signal.aborted) return
      if (graph) stale()
      message(why, true)
    } finally {
      if (controller === activeRequest) controller = null
    }
  }

  async function send(action: Action<SceneGraphPatch>) {
    if (!graph || saving || outdated) return
    if (
      action.op !== 'remove' &&
      [...drafts].some((op) => op !== action.op) &&
      !window.confirm('Save this edit and discard the other unsaved drafts for this object?')
    )
      return
    const gen = generation
    controller?.abort()
    const current = (controller = new AbortController())
    saving = true
    message('Saving…')
    controls.disabled = true
    const patch: SceneGraphPatch = { ...action, expectedRevision: graph.revision, expectedVersion: graph.version }
    try {
      const response = await fetch(endpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders() },
        body: JSON.stringify(patch),
        signal: current.signal,
      })
      if (gen !== generation) return
      if (response.status === 409) {
        stale()
        return
      }
      const parsed = await response.json()
      if (gen !== generation) return
      if (!response.ok)
        throw new Error(
          response.status === 403
            ? 'An editor link is required to save.'
            : parsed.error || 'Save failed. Review the selected object.',
        )
      if (!Array.isArray(parsed.nodes) || parsed.frame !== 'scene') throw new Error('Refresh to check the saved scene.')
      graph = parsed
      if (action.op === 'confirm' && action.thingId) selectedId = action.thingId
      if (action.op === 'split') {
        const separated = graph?.nodes.find(n => n.observations.some(o =>
          o.scanId === action.scanId && o.objectId === action.objectId))
        if (separated) selectedId = separated.id
      }
      render()
      message(
        {
          confirm: action.op === 'confirm' && action.thingId ? 'Linked. Open Source observations to split.' : 'Identity saved.',
          split: 'Separated for review. To undo, link to the original object once confirmed.',
          state: 'State recorded.',
          relate: 'Relationship saved.',
          annotate: 'Overlay saved.',
          remove: 'Removed.',
        }[action.op],
      )
    } catch (e) {
      if (gen === generation)
        message(
          e instanceof Error && !(e instanceof TypeError) ? e.message : 'Save failed. Check the connection.',
          true,
        )
    } finally {
      if (gen === generation) {
        controller = null
        saving = false
        controls.disabled = outdated
      }
    }
  }

  function selectSecond() {
    const nodes = graph?.nodes ?? []
    const first = nodes.find((n) => n.id === select('first').value)
    select('second').replaceChildren(...nodeList(nodes, (n) => !!first && confirmed(n) && canAlign(first, n)))
    updateAr()
  }

  if (navigator.xr)
    void navigator.xr
      .isSessionSupported('immersive-ar')
      .then((ok) => {
        arAvailable = ok
        updateAr()
      })
      .catch(() => {})
  select('first').onchange = selectSecond
  select('second').onchange = updateAr
  button('ar').onclick = () => beginAr(false)
  button('vps').onclick = () => beginAr(true)
  function beginAr(vps: boolean) {
    const first = vps ? selected() : graph?.nodes.find((n) => n.id === select('first').value)
    if (!graph || !first || outdated || arSession) return
    const mode = vps ? vpsConfig(first) : graph.nodes.find((n) => n.id === select('second').value)
    if (!mode) return
    const gen = generation
    const version = graph.version
    void startSceneAR(graph, first, mode, (session) => {
      if (gen !== generation || version !== graph?.version || outdated) {
        void session.end()
        return
      }
      arSession = session
      session.addEventListener(
        'end',
        () => {
          if (arSession === session) arSession = null
        },
        { once: true },
      )
    }).catch(() => {
      if (gen === generation)
        message(
          vps
            ? 'VPS requires WebXR raw camera access. Check browser support and permissions.'
            : 'AR needs hit testing and camera access. Check browser permissions.',
          true,
        )
    })
  }
  select('object').onchange = () => choose(select('object').value)
  input('numbers').onchange = draw
  button('focus').onclick = () => {
    const n = selected()
    if (n && !n.stale) options.focus(n.position)
  }
  button('publish').onclick = async () => {
    if (drawPublish() !== null) return
    if (saving || !graph || outdated) return message('Refresh the Place before publishing.', true)
    if (drafts.size) return message('Save or discard your drafts before publishing.', true)
    if (!window.confirm('Publish this Place to the Hub’s connected Memory account? This includes reviewed objects, available coordinates, evidence references and retained Quest sightings. Existing recipients see the new revision. No images are sent.')) return
    await publish()
  }
  async function publish(observation?: {thingId:string;scanId:string;objectId:string;alias:string;room:string;spatial:boolean}) {
    if (drawPublish() !== null) return
    if (saving || !graph || outdated) return message('Refresh the Place before publishing.', true)
    if (drafts.size) return message('Save or discard your drafts before publishing.', true)
    const gen = generation
    const link = at<HTMLAnchorElement>('memory')
    link.hidden = true
    saving = true
    controls.disabled = true
    message('Publishing to Memory…')
    try {
      const path = observation ? '/scene-graph/publish-observation' : '/scene-graph/publish'
      const response = await fetch(options.url('/worlds/' + encodeURIComponent(slug) + path), {
        method:'POST',headers:{'Content-Type':'application/json',...noQueueHeaders()},
        body: JSON.stringify({expectedVersion:graph.version,expectedRevision:graph.revision,observation}),
      })
      const data = await response.json()
      if (gen !== generation) return
      if (!response.ok) return message(data.error || 'Only the Place owner can publish.',true)
      message(observation ? 'Published this observation separately. Open Scanned Places in Companion Memory to preview and share it.' : 'Memory revision ' + data.revision + ' · ' + data.objects + ' objects · ' + data.sightings + ' sightings. Open Places in Memory to ask and share.')
      const { memoryPlaceLink } = await import('../shared/memory-place-link.ts')
      const href = await memoryPlaceLink(data.id)
      if (gen === generation && href) { link.href = href; link.hidden = false }
    } catch {
      if (gen === generation) message('Check Places in Memory before retrying.',true)
    } finally {
      if (gen === generation) { saving = false; controls.disabled = outdated }
    }
  }
  button('reload').onclick = () => {
    if (discard()) {
      resetDraft()
      void refresh(true)
    }
  }
  button('discard').onclick = () => {
    render()
    message('Draft cleared.')
  }
  select('identity').onchange = () => {
    closeSource?.()
    at('comparison')?.remove()
    const linking = !!select('identity').value
    const a = selected()
    const b = graph?.nodes.find(n => n.id === select('identity').value)
    if (a && b && graph) {
      const comparison = document.createElement('div')
      comparison.className = 'sa-observation'
      comparison.id = 'sa-comparison'
      const heading = document.createElement('strong')
      heading.textContent = sameSpace(a, b)
        ? new Vector3().copy(a.position).distanceTo(b.position).toFixed(2) + ' m between centers'
        : 'No shared metric placement'
      const note = document.createElement('p')
      note.textContent = 'Check both observations before linking. You can split them again later.'
      comparison.append(heading, note)
      for (const item of [a, b]) {
        const number = graph.nodes.indexOf(item) + 1
        const view = item.observations.find(o => o.sourceView && !o.stale)
        const name = document.createElement('strong')
        name.textContent = '#' + number + ' · ' + item.label + (view ? '' : ' · no verified photo')
        comparison.append(name)
        if (view) offerSource(view, number, comparison)
      }
      button('confirm').before(comparison)
    }
    button('confirm').textContent = linking ? 'Link to this object' : 'Confirm object'
    input('name').disabled = linking
    input('name').value = graph?.nodes.find((n) => n.id === (select('identity').value || selectedId))?.label ?? ''
  }
  select('relation').replaceChildren(...SCENE_RELATIONS.map((r) => new Option(r.replaceAll('-', ' '), r)))
  for (const [id, op] of Object.entries({ review: 'confirm', compose: 'annotate', state: 'state', link: 'relate' })) {
    form(id).oninput = () => {
      drafts.add(op)
      button('discard').hidden = false
      if (id === 'compose') {
        preview = null
        button('save').disabled = true
        at('draft').hidden = true
        draw()
      }
    }
  }
  form('review').onsubmit = (e) => {
    e.preventDefault()
    const thingId = select('identity').value
    void send({ op: 'confirm', id: selectedId, ...(thingId ? { thingId } : { label: input('name').value.trim() }) })
  }
  form('state').onsubmit = (e) => {
    e.preventDefault()
    void send({
      op: 'state',
      id: selectedId,
      key: input('key').value.trim(),
      value: input('value').value.trim(),
      evidence: input('source').value.trim() || undefined,
    })
  }
  form('link').onsubmit = (e) => {
    e.preventDefault()
    void send({
      op: 'relate',
      id: selectedId,
      to: select('to').value,
      relation: select('relation').value as SceneRelationKind,
      evidence: input('proof').value.trim(),
    })
  }
  form('compose').onsubmit = (e) => {
    e.preventDefault()
    const n = selected()
    if (!n || !graph) return
    try {
      preview = overlayIntent(request().value, n, graph.nodes.indexOf(n) + 1)
      const d = preview.offset
      at('draft').textContent = preview.title + ' · Offset XYZ in metres ' + [d.x, d.y, d.z].join(' / ')
      at('draft').hidden = false
      button('save').disabled = false
      message('Preview only. Save to keep it.')
      draw()
    } catch (err) {
      message((err as Error).message, true)
    }
  }
  button('save').onclick = () => {
    if (preview) void send({ op: 'annotate', id: selectedId, ...preview })
  }
  panel.ontoggle = () => {
    // Opened, it says what the page knows by now: the share route's role and whether sign-in is off.
    drawPublish()
    if (open()) void refresh()
    else closeSource?.()
    draw()
  }

  // A graph read can visit every GLB in a Place. Coalesce scan and editor events,
  // wait for pending writes, and avoid rereading a change our own save just returned.
  function changed(revision = Infinity) {
    if (!slug || (!graph && !controller && revision === Infinity)) return
    pendingRevision = Math.max(pendingRevision, revision)
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (controller) return changed(pendingRevision)
      const needsRead = pendingRevision > (graph?.revision ?? -1)
      pendingRevision = 0
      if (needsRead) void refresh(true)
    }, 350)
  }

  function reset() {
    generation++
    controller?.abort()
    controller = null
    pendingRevision = 0
    void arSession?.end().catch(() => {})
    arSession = null
    clearTimeout(timer)
    graph = null
    selectedId = ''
    slug = ''
    saving = false
    outdated = false
    render()
    message('')
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh()
  })

  drawPublish()

  return {
    reset,
    frame,
    unsaved,
    open,
    /** Draws Publish to Memory again, once the page knows who it is for in this Place. */
    drawPublish,
    loaded(world: WorldProject) {
      slug = world.shareSlug
      drawPublish()
      if (world.sceneGraphSummary?.annotations || open()) void refresh(true)
    },
    tab(things: boolean) {
      active = things
      if (active) void refresh(true)
      else closeSource?.()
      draw()
    },
    changed,
    pick(scanId: string, objectId: string) {
      if (!open() || !graph) return false
      const node = graph.nodes.find((n) =>
        n.observations.some((o) => o.scanId === scanId && (o.targetId === objectId || o.objectId === objectId)),
      )
      return !!node && choose(node.id, true)
    },
  }
}
