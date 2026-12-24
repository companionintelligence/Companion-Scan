import { signedWsUrl } from '../shared/url-token.ts'
import { peerConnectionConfig } from '../rtc/ice-servers.ts'
/**
 * LiveFeed — desktop viewer-side WebRTC receiver.
 *
 * Renders the phone's incoming video stream in a floating, draggable
 * picture-in-picture panel.  Also fires scan-update events when the phone
 * sends metadata messages alongside the stream (e.g. detection counts).
 *
 * Usage:
 *   const feed = new LiveFeed('room-abc')
 *   feed.mount(document.body)
 *   feed.connect()
 *   feed.disconnect()
 */

export interface FeedStatus {
  state: 'idle' | 'connecting' | 'live' | 'error' | 'disconnected'
  message: string
}

export type FeedStatusCallback = (s: FeedStatus) => void

/** Called when the phone sends an out-of-band metadata message over the data channel */
export type MetaCallback = (meta: Record<string, unknown>) => void

/**
 * Scan-data messages arriving on the phone's `scan` data channel:
 *   { t: 'hello', startedAt }                  — new live session, reset state
 *   { t: 'pts',  p: [x,y,z, x,y,z, …] }        — point-cloud delta batch
 *   { t: 'dets', items: [{label, pos, …}] }    — current detection snapshot
 *   { t: 'pose', p: [x,y,z], q: [x,y,z,w] }    — phone camera pose
 */
export type ScanDataCallback = (msg: Record<string, unknown>) => void

/** Signal-reconnect backoff, matching RtcBroadcaster's 1s→15s. */
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 15 * 1000

export class LiveFeed {
  private _roomId: string
  private _ws: WebSocket | null = null
  private _pc: RTCPeerConnection | null = null
  private _dataChannel: RTCDataChannel | null = null
  private _container: HTMLElement | null = null
  private _video: HTMLVideoElement | null = null
  private _onStatus: FeedStatusCallback | null = null
  private _onMeta: MetaCallback | null = null
  private _onData: ScanDataCallback | null = null
  private _connected = false
  private _open = false

  private _reconnectDelay = RECONNECT_BASE_MS
  private _reconnectAttempt = 0
  private _reconnectHandle: ReturnType<typeof setTimeout> | null = null
  /** Counts the signal sockets asked for, so one whose URL was still being signed when a newer one was asked for is never opened. */
  private _signalAsks = 0

  constructor(roomId: string) {
    this._roomId = roomId
  }

  set onStatus(fn: FeedStatusCallback) { this._onStatus = fn }
  set onMeta(fn: MetaCallback) { this._onMeta = fn }
  set onData(fn: ScanDataCallback) { this._onData = fn }
  get isOpen(): boolean { return this._open }

  /** Inject the panel DOM into parentEl */
  mount(parentEl: HTMLElement): void {
    if (this._container) return
    this._container = this._buildPanel()
    parentEl.appendChild(this._container)
    this._video = this._container.querySelector<HTMLVideoElement>('#livefeed-video')
  }

  /** Open the panel UI */
  show(): void {
    if (!this._container) return
    this._open = true
    this._container.classList.remove('is-hidden')
    requestAnimationFrame(() => {
      if (this._container) this._container.classList.add('is-open')
    })
  }

  /** Hide the panel UI */
  hide(): void {
    if (!this._container) return
    this._open = false
    this._container.classList.remove('is-open')
    setTimeout(() => {
      if (this._container && !this._open) this._container.classList.add('is-hidden')
    }, 250)
  }

  toggle(): void { this._open ? this.hide() : this.show() }

  /**
   * The room to wait in, shown in the panel's Room field. A live connection keeps its room: a change waits until it is
   * disconnected, so the field never names a room the panel is not in.
   */
  setRoom(roomId: string): void {
    if (this._connected) return
    this._roomId = roomId
    const input = this._container?.querySelector<HTMLInputElement>('#livefeed-room-input')
    if (input) input.value = roomId
  }

  /** Begin WebRTC handshake — connects to signaling WS as 'viewer' */
  connect(): void {
    if (this._connected) return
    this._connected = true
    this._showConnected()
    this._status('connecting', 'Connecting…')
    void this._openSignal()
  }

  disconnect(): void {
    this._connected = false
    // Cancel any scheduled retry: without this a reconnect queued before the
    // user closed the panel fires afterwards and reopens the socket.
    if (this._reconnectHandle !== null) {
      clearTimeout(this._reconnectHandle)
      this._reconnectHandle = null
    }
    this._reconnectDelay = RECONNECT_BASE_MS
    this._reconnectAttempt = 0
    this._dataChannel?.close()
    this._pc?.close()
    this._ws?.close()
    this._dataChannel = null
    this._pc = null
    this._ws = null
    this._setVideoSrc(null)
    this._showConnected()
    this._status('disconnected', 'Disconnected')
  }

  /**
   * The Connect button says what a press does now. It follows the connection, whoever made it: Watch a scan live connects
   * without a press. A button left on Connect made the first press disconnect.
   */
  private _showConnected(): void {
    const button = document.getElementById('livefeed-connect-btn')
    if (button) button.textContent = this._connected ? 'Disconnect' : 'Connect'
  }

  // ── Signaling ──────────────────────────────────────────────────────────────

  private async _openSignal(): Promise<void> {
    const ask = ++this._signalAsks
    // A socket sends no header, so in a shell its URL carries a URL token for it (src/shared/url-token.ts).
    const url = await signedWsUrl(`/rtc-signal?role=viewer&room=${encodeURIComponent(this._roomId)}`)
    // Disconnected, or asked again, while the URL was signed.
    if (!this._connected || ask !== this._signalAsks) return

    // Guarded: `new WebSocket()` throws synchronously on a malformed URL or a
    // blocked scheme, and this runs inside the Live button's click handler —
    // an unguarded throw surfaced as an uncaught error with the panel stuck on
    // "Connecting…". RtcBroadcaster has guarded the same call all along.
    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch (e) {
      this._connected = false
      this._showConnected()
      this._status('error', `Signal WS failed: ${e instanceof Error ? e.message : String(e)}`)
      return
    }
    this._ws = ws

    ws.addEventListener('open', () => {
      this._reconnectDelay = RECONNECT_BASE_MS
      this._reconnectAttempt = 0
      this._status('connecting', 'Waiting for phone…')
    })

    ws.addEventListener('message', (ev) => {
      // One malformed relay frame used to throw inside this listener and take
      // the whole session down. The broadcaster already logged and ignored.
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(ev.data as string) as Record<string, unknown>
      } catch {
        console.warn('[livefeed] Ignoring malformed signal frame')
        return
      }
      void this._handleSignal(msg)
    })

    ws.addEventListener('error', () => {
      this._status('error', 'Signal error — is the server running?')
    })

    ws.addEventListener('close', () => {
      if (!this._connected) return
      // Was a flat 2s retry forever, which hammers a server that is simply
      // down and never tells the user how long it has been failing. Same
      // 1s→15s backoff the broadcaster uses, and the attempt count goes in the
      // status so a stuck panel is legible rather than an eternal spinner.
      this._reconnectAttempt++
      const seconds = Math.round(this._reconnectDelay / 1000)
      this._status('connecting', `Signal disconnected — retrying in ${seconds}s (attempt ${this._reconnectAttempt})`)
      if (this._reconnectHandle !== null) clearTimeout(this._reconnectHandle)
      this._reconnectHandle = setTimeout(() => {
        if (this._connected) void this._openSignal()
      }, this._reconnectDelay)
      this._reconnectDelay = Math.min(this._reconnectDelay * 2, RECONNECT_MAX_MS)
    })
  }

  private async _handleSignal(msg: Record<string, unknown>): Promise<void> {
    switch (msg['type']) {

      case 'peer-ready':
        this._status('connecting', 'Phone connected — negotiating…')
        break

      case 'offer': {
        this._status('connecting', 'Received offer — answering…')
        await this._answerOffer(msg as unknown as RTCSessionDescriptionInit)
        break
      }

      case 'ice': {
        if (!this._pc) return
        try {
          await this._pc.addIceCandidate(new RTCIceCandidate(msg['candidate'] as RTCIceCandidateInit))
        } catch { /* stale — ignore */ }
        break
      }

      case 'peer-left':
        this._status('connecting', 'Phone disconnected — waiting…')
        this._setVideoSrc(null)
        this._dataChannel?.close()
        this._pc?.close()
        this._dataChannel = null
        this._pc = null
        break

      case 'meta':
        this._onMeta?.(msg as Record<string, unknown>)
        break
    }
  }

  private async _answerOffer(offer: RTCSessionDescriptionInit): Promise<void> {
    const pc = new RTCPeerConnection(peerConnectionConfig())
    this._pc = pc

    pc.addEventListener('track', (e) => {
      if (e.streams[0]) {
        this._setVideoSrc(e.streams[0])
        this._status('live', 'Live')
      }
    })

    pc.addEventListener('datachannel', (e) => {
      this._bindDataChannel(e.channel)
    })

    pc.addEventListener('icecandidate', (e) => {
      if (e.candidate) {
        this._send({ type: 'ice', candidate: e.candidate.toJSON() })
      }
    })

    pc.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'connected') {
        this._status('live', 'Live')
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this._status('connecting', 'Reconnecting…')
      }
    })

    await pc.setRemoteDescription(new RTCSessionDescription(offer))
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    this._send({ type: 'answer', sdp: answer.sdp })
  }

  private _bindDataChannel(channel: RTCDataChannel): void {
    this._dataChannel?.close()
    this._dataChannel = channel
    channel.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as Record<string, unknown>
        // 'meta' frames (pose/frustum metadata) keep the legacy callback;
        // geometry frames ('hello' | 'pts' | 'dets' | 'pose') go to onData.
        if (msg['type'] === 'meta') {
          this._onMeta?.(msg)
        } else {
          this._onData?.(msg)
        }
      } catch {
        this._onMeta?.({ type: 'meta', raw: event.data })
      }
    })
  }

  private _send(msg: Record<string, unknown>): void {
    if (this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify(msg))
    }
  }

  // ── Video helper ──────────────────────────────────────────────────────────

  private _setVideoSrc(stream: MediaStream | null): void {
    if (!this._video) return
    if (stream) {
      this._video.srcObject = stream
      void this._video.play().catch(() => { /* autoplay policy: requires muted */ })
    } else {
      this._video.srcObject = null
    }
  }

  // ── Status helper ─────────────────────────────────────────────────────────

  private _status(state: FeedStatus['state'], message: string): void {
    this._onStatus?.({ state, message })
    // Update badge in panel header
    const badge = document.getElementById('livefeed-status-badge')
    if (!badge) return
    badge.textContent = message
    badge.classList.toggle('is-live', state === 'live')
    badge.classList.toggle('is-error', state === 'error')
    // Pulse dot
    const dot = document.getElementById('livefeed-dot')
    if (dot) {
      dot.classList.toggle('is-live', state === 'live')
      dot.classList.toggle('is-error', state === 'error')
    }
  }

  // ── Panel builder ─────────────────────────────────────────────────────────

  private _buildPanel(): HTMLElement {
    const el = document.createElement('div')
    el.id = 'livefeed-panel'
    el.className = 'viewer-livefeed-panel is-hidden'
    el.innerHTML = `
      <div id="livefeed-header">
        <div id="livefeed-dot"></div>
        <strong>Live view</strong>
        <span id="livefeed-status-badge" class="ed-say">Idle</span>
        <button id="livefeed-close-btn" class="ed-btn is-quiet is-small" type="button">Close</button>
      </div>
      <div id="livefeed-video-wrap">
        <video id="livefeed-video" autoplay playsinline muted></video>
        <div id="livefeed-placeholder">
          Waiting for phone stream…
        </div>
      </div>
      <div id="livefeed-room-row">
        <span id="livefeed-room-label" class="ed-say">Room</span>
        <!-- Value assigned as a DOM property below, not baked in here: a
             hardcoded "default" displayed a room the code was not using, and
             the Connect handler reads this field back — so the wrong label
             became the real room the moment anyone clicked it. -->
        <input id="livefeed-room-input" class="ci-input" type="text" maxlength="40" spellcheck="false">
        <button id="livefeed-connect-btn" class="ed-btn is-line is-small" type="button">Connect</button>
      </div>
    `

    // Show the room actually in use — the world this editor is viewing.
    el.querySelector<HTMLInputElement>('#livefeed-room-input')!.value = this._roomId

    // Close button
    el.querySelector<HTMLButtonElement>('#livefeed-close-btn')!.addEventListener('click', () => this.hide())

    // Connect / Disconnect button
    const connectBtn = el.querySelector<HTMLButtonElement>('#livefeed-connect-btn')!
    connectBtn.addEventListener('click', () => {
      if (this._connected) {
        this.disconnect()
      } else {
        const roomInput = el.querySelector<HTMLInputElement>('#livefeed-room-input')!
        this._roomId = roomInput.value.trim() || 'default'
        this.connect()
      }
    })

    // Hide placeholder once video is playing
    const video = el.querySelector<HTMLVideoElement>('#livefeed-video')!
    video.addEventListener('play', () => {
      const ph = el.querySelector<HTMLElement>('#livefeed-placeholder')
      if (ph) ph.classList.add('is-hidden')
    })
    video.addEventListener('emptied', () => {
      const ph = el.querySelector<HTMLElement>('#livefeed-placeholder')
      if (ph) ph.classList.remove('is-hidden')
    })

    // Drag to reposition
    this._makeDraggable(el)

    return el
  }

  private _makeDraggable(el: HTMLElement): void {
    const header = el.querySelector<HTMLElement>('#livefeed-header')!
    let ox = 0, oy = 0, startX = 0, startY = 0
    const onMove = (cx: number, cy: number) => {
      const parent = el.offsetParent as HTMLElement | null
      if (!parent) return
      const pw = parent.clientWidth, ph = parent.clientHeight
      const ew = el.offsetWidth, eh = el.offsetHeight
      let nx = ox + (cx - startX)
      let ny = oy + (cy - startY)
      nx = Math.max(0, Math.min(pw - ew, nx))
      ny = Math.max(0, Math.min(ph - eh, ny))
      el.style.setProperty('--livefeed-left', `${nx}px`)
      el.style.setProperty('--livefeed-top', `${ny}px`)
      el.classList.add('is-dragged')
    }
    header.addEventListener('mousedown', (e) => {
      startX = e.clientX; startY = e.clientY
      const rect = el.getBoundingClientRect()
      const prect = (el.offsetParent as HTMLElement)?.getBoundingClientRect() ?? { left: 0, top: 0 }
      ox = rect.left - prect.left; oy = rect.top - prect.top
      const up   = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
      const move = (ev: MouseEvent) => onMove(ev.clientX, ev.clientY)
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
      e.preventDefault()
    })
    header.addEventListener('touchstart', (e) => {
      const t = e.touches[0]
      if (!t) return
      startX = t.clientX; startY = t.clientY
      const rect = el.getBoundingClientRect()
      const prect = (el.offsetParent as HTMLElement)?.getBoundingClientRect() ?? { left: 0, top: 0 }
      ox = rect.left - prect.left; oy = rect.top - prect.top
      const up   = () => { window.removeEventListener('touchmove', move); window.removeEventListener('touchend', up) }
      const move = (ev: TouchEvent) => { const tc = ev.touches[0]; if (tc) onMove(tc.clientX, tc.clientY) }
      window.addEventListener('touchmove', move, { passive: false })
      window.addEventListener('touchend', up)
      e.preventDefault()
    }, { passive: false })
  }
}
