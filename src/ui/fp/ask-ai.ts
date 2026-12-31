/**
 * Ask an AI about Home (A30, wave 29's 0015): connects an assistant on a computer to the place from the phone. Choose
 * the assistant and Connect: that makes its key and tests it. Then the setup goes to the computer. This assistant has its own expiring key. Private installations require a scoped, MCP-only grant for a named
 * Place. Keep the secret in this page only. Show setup draws it as dots.
 */
import { probeAgentAccess, testAgentKey, type KeyTest } from '../../agents/agent-check.ts'
import {
  addressReach,
  AGENT_KEY_PLACEHOLDER,
  agentEndpoint,
  agentSetup,
  CHATGPT_GRANT,
  CHATGPT_QUESTION,
  maskKey,
  setupToCopy,
  setupToSend,
  type AgentAccess,
  type AgentClient,
  type AgentSetup,
} from '../../agents/agent-setup.ts'
import { keysInForce, linkToken, placeWorld, serverBase, stoppedKeys, type PlaceKey, type PlaceShare } from '../../project/share-model.ts'
import { apiBase } from '../../shared/api-base.ts'
import { shareText } from '../../shared/share-text.ts'
import { serverSignInOn } from '../../shared/sign-in-status.ts'
import { clearCopyFallback } from '../copy-text.ts'
import type { WorldMember, WorldProject } from '../../world/types.ts'
import { backStack, type BackStack } from './back-stack.ts'
import { fpButton, setButtonBusy, setButtonUnavailable } from './button.ts'
import { fpChip, fpChips, setChipSelected } from './chip.ts'
import { confirmSheet } from './confirm.ts'
import { copyAndSay } from './copy.ts'
import { h, iconEl, uid } from './dom.ts'
import { failureText } from './failure-text.ts'
import { fpField } from './field.ts'
import { fpCaution, fpDetailsCard, fpErrorCard } from './notices.ts'
import { openPage, type PageHandle } from './page.ts'
import { fpPill } from './pill.ts'
import { fpList, fpRow } from './row.ts'
import type { ShareHost } from './share.ts'
import {
  accessOff,
  accessSignIn,
  ASK_COPY,
  askIntro,
  askTitle,
  cantReach,
  chatGptReach,
  endsWhen,
  KEY_DAYS_FIRST,
  KEY_LASTS,
  keyMade,
  keyNotMade,
  keysFor,
  keysFull,
  keysNeedSignIn,
  keyWorks,
  noAnswer,
  ownerOnly,
  SHARE_COPY,
  stoppedKey,
  turnedOff,
  turnOffKeyBody,
  turnOffKeyTitle,
} from './share-copy.ts'
import { showToast } from './toast.ts'

/** The assistants, in the design's order. */
export const ASK_CLIENTS: readonly AgentClient[] = ['claude-code', 'claude-desktop', 'chatgpt', 'hermes', 'openclaw', 'opencode']

/** The key this page made, for as long as the page is open. */
interface MadeKey {
  memberId: string
  name: string
  endsAt: number
  token: string
}

export interface AskOptions {
  /** The page closed, by Back: the Share sheet opens again. */
  onBack?: () => void
  /** What Back names: Share, unless the page was opened from somewhere else. */
  back?: string
  now?: () => number
}

export function openAskPage(doc: Document, host: ShareHost, options: AskOptions = {}, stack: BackStack = backStack()): PageHandle {
  const { placeName, serverName } = host
  const now = options.now ?? (() => Date.now())
  // The world Share reads too: the editor names its own, which a Place opened by a link may have under another name.
  const place = host.world ?? placeWorld(host.projectId)
  const world = encodeURIComponent(place)
  // Only the web deployment can nominate a private listener. A native shell keeps its selected server.
  const testEndpoint = agentEndpoint(apiBase(), host.serverUrl)

  let share: PlaceShare | null = null
  /** Whether the server has sign-in on, null until it says. With it off, nobody here is given the owner's link. */
  let signInOn: boolean | null = null
  let members: readonly WorldMember[] = []
  /**
   * The Place the world is filed in, as its record says (null for none), or undefined until a record names one. The editor
   * can open a world by its own name with no Place in the address, so `host.projectId` does not say it there.
   */
  let filedIn: string | null | undefined
  let key: MadeKey | null = null
  // Never reuse a regular or spatial key for the bridge, or send the bridge key to a different client.
  let bridgeKey: MadeKey | null = null
  let client: AgentClient = 'claude-code'
  let setupShown = false
  let result: KeyTest | null = null

  const heading = h(doc, 'h1', 'fp-t-title fp-ask-title', {}, [askTitle(placeName)])
  const access = h(doc, 'div', 'fp-ask-access', {}, [h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' })])
  const steps = h(doc, 'div', 'fp-ask-steps', { hidden: '' })
  const keysPart = h(doc, 'div', 'fp-ask-keys', { id: 'ask-keys', hidden: '' })
  const page = openPage(doc, {
    heading,
    body: [
      heading,
      h(doc, 'p', 'fp-sheet-text fp-ask-intro', {}, [askIntro(placeName, serverName)]),
      fpCaution(doc, ASK_COPY.cost),
      access,
      steps,
      keysPart,
    ],
    back: { label: options.back ?? SHARE_COPY.share },
    className: 'fp-ask-page',
    onClose: (reason) => {
      key = null
      bridgeKey = null
      clearCopyFallback()
      // Share opens again for a Back only. The editor clears its sheets when it goes to another Place, and Share for the
      // Place left must not open over the next one.
      if (reason === 'back') options.onBack?.()
    },
  }, stack)
  page.element.id = 'ask-page'

  // ── The address an assistant is given ──────────────────────────────────────
  /** The server's address as another computer reaches it: its own name for itself where this page came from localhost. */
  const endpoint = (): string => {
    const named = share ? serverBase(share) : null
    return named && addressReach(testEndpoint) === 'this-computer' ? agentEndpoint(named, named) : testEndpoint
  }
  const privateMode = (): boolean => share?.agentPrivate === true
  const setup = (): AgentSetup => agentSetup(client, {
    url: endpoint(), key: client === 'chatgpt' ? AGENT_KEY_PLACEHOLDER : key?.token ?? AGENT_KEY_PLACEHOLDER,
    place,
  })

  // ── 1 Choose the assistant and connect ───────────────────────────────────────────────────────────
  // The key is named after the assistant unless someone names it.
  const clientTitle = (of: AgentClient): string => agentSetup(of, { url: 'https://scan.invalid/api/mcp', key: AGENT_KEY_PLACEHOLDER }).title
  const name = fpField(doc, { label: ASK_COPY.name, placeholder: clientTitle(client), autocomplete: 'off' })
  name.input.id = 'ask-key-name'
  name.element.querySelector('label')?.setAttribute('for', name.input.id)
  name.input.maxLength = 60
  const lasts = selectField(doc, ASK_COPY.lasts, KEY_LASTS.map((choice) => ({ value: String(choice.days), label: choice.label })), String(KEY_DAYS_FIRST))
  lasts.select.id = 'ask-key-lasts'
  lasts.element.querySelector('label')?.setAttribute('for', lasts.select.id)
  const scope = selectField(doc, ASK_COPY.reads, [
    { value: 'facts', label: 'Facts and sightings' },
    { value: 'spatial', label: 'Also share layout and 3D models' },
  ], 'facts')
  scope.select.id = 'ask-key-scope'
  scope.element.querySelector('label')?.setAttribute('for', scope.select.id)
  const makeButton = fpButton(doc, { label: ASK_COPY.connect, kind: 'primary', icon: 'key-round', block: true, onClick: () => { void makeKey() } })
  makeButton.id = 'ask-make-key'
  const keyProblem = h(doc, 'div', 'fp-ask-result', { 'aria-live': 'polite' })
  const fields = h(doc, 'div', 'fp-ask-fields', { id: 'ask-options-fields', hidden: '' }, [name.element, lasts.element])
  const optionsButton = h(doc, 'button', 'fp-btn is-text fp-details', { type: 'button', id: 'ask-options', 'aria-expanded': 'false', 'aria-controls': fields.id }, [
    h(doc, 'span', 'fp-btn-label', {}, [ASK_COPY.options]),
    iconEl(doc, 'chevron-down', 18),
  ])
  optionsButton.addEventListener('click', () => {
    fields.hidden = !fields.hidden
    optionsButton.setAttribute('aria-expanded', String(!fields.hidden))
  })
  // What it can read is asked outright, where the server gives a choice: that is what the person shares.
  const keyForm = h(doc, 'div', 'fp-ask-form', {}, [scope.element, makeButton, keyProblem, optionsButton, fields])
  const keyDone = h(doc, 'div', 'fp-ask-made', { id: 'ask-key-made', role: 'status' })

  const makeKey = async (): Promise<void> => {
    const label = name.input.value.trim() || clientTitle(client)
    keyProblem.replaceChildren()
    setButtonBusy(doc, makeButton, ASK_COPY.connecting)
    const bridge = client === 'chatgpt'
    const requested = bridge ? CHATGPT_GRANT.scope : privateMode() ? scope.select.value : undefined
    chips.forEach(chip => { chip.disabled = true })
    scope.select.disabled = true
    // A phone with sign-in off holds no credential of its own. The server makes a private key only for a caller that
    // holds a role. The editor link's key is that role, as it is for Share's jobs (./share.ts, `queueJob`).
    const body = { label, days: bridge ? CHATGPT_GRANT.days : Number(lasts.select.value), ...(requested ? { scope: requested } : {}) }
    const ask = (credential: string): Promise<Response | null> =>
      host.request('POST', `/worlds/${world}/members${credential ? `?token=${encodeURIComponent(credential)}` : ''}`, body)
    const token = linkToken(share, 'editor')
    let response = await ask(token)
    // The owner turned that link off while this page was open: the server refuses the old key. The place is read again
    // and the key asked for once more with the link in force now. Not once the page has closed: nobody would hold it.
    if (token && response?.status === 403 && page.open) {
      await readPlace()
      const current = linkToken(share, 'editor')
      if (current !== token && page.open) response = await ask(current)
    }
    const made = response?.ok ? await response.json().catch(() => null) as { member?: WorldMember, token?: string } | null : null
    const why = response?.status === 409 ? keysFull(placeName)
      : await failureText(response?.status ?? 0, response ? keyNotMade(serverName) : cantReach(serverName))
    chips.forEach(chip => { chip.disabled = false })
    scope.select.disabled = bridge
    setButtonBusy(doc, makeButton, null)
    if (!page.open) return
    if (requested && made && (made.member?.agentScope !== requested || !made.token?.startsWith(`viewer-${requested}-`))) {
      keyProblem.replaceChildren(resultLine(doc, 'The server did not confirm this access level. Check the keys for this Place before trying again.', false))
      return
    }
    if (!made?.member?.expiresAt || !made.token || !(Date.parse(made.member.expiresAt) > now())) {
      keyProblem.replaceChildren(resultLine(doc, why, false))
      return
    }
    const created = { memberId: made.member.memberId, name: made.member.label ?? label, endsAt: Date.parse(made.member.expiresAt), token: made.token }
    if (bridge) bridgeKey = created
    else {
      key = created
      result = null
    }
    name.input.value = ''
    members = [...members, made.member]
    draw()
    keyDone.querySelector<HTMLElement>('.fp-pill')?.scrollIntoView?.({ block: 'nearest' })
    if (!bridge) void test()
  }

  // A client is chosen before the grant so the bridge can request its own short-lived facts key.
  let regularDays = String(KEY_DAYS_FIRST)
  let regularScope = 'facts'
  const chips = ASK_CLIENTS.map((option) => {
    const chip = fpChip(doc, { label: clientTitle(option), selected: option === client, onClick: () => {
      clearCopyFallback()
      keyProblem.replaceChildren()
      if (client !== 'chatgpt' && option === 'chatgpt') {
        regularDays = lasts.select.value
        regularScope = scope.select.value
        lasts.select.value = String(CHATGPT_GRANT.days)
        scope.select.value = CHATGPT_GRANT.scope
      } else if (client === 'chatgpt' && option !== 'chatgpt') {
        lasts.select.value = regularDays
        scope.select.value = regularScope
      }
      client = option
      name.input.placeholder = clientTitle(option)
      chips.forEach((each, at) => setChipSelected(each, ASK_CLIENTS[at] === client))
      draw()
    } })
    chip.dataset['client'] = option
    return chip
  })
  const chatGpt = fpCaution(doc, chatGptReach(serverName), 'globe')
  // ── 2 Set up the assistant ─────────────────────────────────────────────────
  const bridgeSteps = h(doc, 'ol', 'fp-sheet-text', { id: 'ask-bridge-steps' })
  const bridgeCopy = fpButton(doc, { label: 'Copy private key', icon: 'key-round', block: true, onClick: () => {
    if (client === 'chatgpt' && bridgeKey && bridgeKey.endsAt > now()) {
      void copyAndSay(doc, bridgeKey.token, bridgeCopy, 'Key copied. Save it in the bridge file only.')
    }
  } })
  bridgeCopy.id = 'ask-bridge-key'
  const holdsKey = fpCaution(doc, ASK_COPY.holdsKey, 'key-round')
  const sendButton = fpButton(doc, { label: ASK_COPY.send, kind: 'primary', icon: 'laptop', block: true, onClick: () => { if (hasKey()) send() } })
  sendButton.id = 'ask-send'
  const copyButton = fpButton(doc, { label: ASK_COPY.copy, icon: 'copy', onClick: () => { if (hasKey()) void copyAndSay(doc, setupToCopy(setup()), copyRow, ASK_COPY.copied) } })
  copyButton.id = 'ask-copy'
  const code = h(doc, 'pre', 'fp-ask-code', { id: 'ask-setup', tabindex: '0' })
  const showButton = h(doc, 'button', 'fp-btn is-text fp-details', { type: 'button', id: 'ask-show', 'aria-expanded': 'false', 'aria-controls': code.id }, [
    h(doc, 'span', 'fp-btn-label', {}, [ASK_COPY.show]),
    iconEl(doc, 'chevron-down', 18),
  ])
  showButton.addEventListener('click', () => {
    setupShown = !setupShown
    draw()
  })
  const copyRow = h(doc, 'div', 'fp-ask-setup-row', {}, [copyButton, showButton])

  const hasKey = (): boolean => {
    if (client === 'chatgpt' ? bridgeKey && bridgeKey.endsAt > now() : key && key.endsAt > now()) return true
    showToast(doc, { message: ASK_COPY.keyFirst, kind: 'info' })
    return false
  }

  /** Asked in the tap itself: a browser opens its share sheet only from one. */
  const send = (): void => {
    const sent = setup()
    void shareText({ title: `Companion Scan, ${sent.title}`, text: setupToSend(sent) })
      .then((outcome) => (outcome === 'unavailable' ? copyAndSay(doc, setupToSend(sent), copyRow, ASK_COPY.copied) : undefined))
  }

  // ── The test, run once the key is made ───────────────────────────────────────────────────────
  const testButton = fpButton(doc, { label: ASK_COPY.test, kind: 'text', onClick: () => { if (hasKey()) void test() } })
  testButton.id = 'ask-test'
  const testResult = h(doc, 'div', 'fp-ask-result', { id: 'ask-result', 'aria-live': 'polite' })
  const test = async (): Promise<void> => {
    const tested = key
    if (!tested || client === 'chatgpt') return
    result = null
    testResult.replaceChildren()
    testButton.hidden = false
    setButtonBusy(doc, testButton, ASK_COPY.testing)
    const answer = await testAgentKey(testEndpoint, tested.token, place)
    setButtonBusy(doc, testButton, null)
    if (!page.open || key !== tested) return
    result = answer
    draw()
  }

  // ── Keys for Home ──────────────────────────────────────────────────────────
  const isOwner = (): boolean => share?.role === 'owner'
  /**
   * The line under the keys, for anyone but the owner. With sign-in off a key made here carries the editor link's key
   * and no account, so the server turns it off with that link too (server/world/world_members.ts, `revokeMember`). With
   * sign-in on the page can't tell whether a key answers to an account or to the link, so the line stays the design's.
   */
  const keysLine = (): string => signInOn === false ? keysNeedSignIn(serverName, linkToken(share, 'editor') !== '') : ownerOnly(placeName)
  const turnOff = async (held: PlaceKey): Promise<void> => {
    const yes = await confirmSheet(doc, { title: turnOffKeyTitle(held.name), body: turnOffKeyBody(placeName), action: ASK_COPY.turnOff, keep: SHARE_COPY.keepOn }, stack)
    if (!yes) return
    const response = await host.request('POST', `/worlds/${world}/members/${encodeURIComponent(held.memberId)}/revoke`)
    if (!response?.ok) {
      showToast(doc, { message: await failureText(response?.status ?? 0, cantReach(serverName)), kind: 'err' })
      return
    }
    showToast(doc, { message: turnedOff(held.name), kind: 'ok' })
    members = members.filter((member) => member.memberId !== held.memberId)
    clearCopyFallback()
    if (bridgeKey?.memberId === held.memberId) bridgeKey = null
    if (key?.memberId === held.memberId) {
      key = null
      result = null
    }
    if (page.open) draw()
  }

  const setUpStep = step(doc, 2, ASK_COPY.setUp, [bridgeSteps, bridgeCopy, holdsKey, sendButton, copyRow, code])
  const bridgeCheck = step(doc, 3, 'Check in ChatGPT', [
    h(doc, 'p', 'fp-sheet-text', {}, [`Choose Companion Scan in a new chat and ask “${CHATGPT_QUESTION}”`]),
  ])
  steps.append(
    step(doc, 1, ASK_COPY.choose, [fpChips(doc, chips, ASK_COPY.choose), chatGpt, keyDone, testResult, testButton, keyForm]),
    setUpStep, bridgeCheck,
  )

  const draw = (): void => {
    const at = now()
    // A key the test refused gives way to the form for a new one.
    const bridge = client === 'chatgpt'
    const active = bridge ? bridgeKey : key
    const ready = active !== null && active.endsAt > at
    keyDone.hidden = !ready || (!bridge && result === 'refused')
    keyForm.hidden = ready && (bridge || result !== 'refused')
    keyDone.replaceChildren(...(ready ? [fpPill(doc, { label: keyMade(active.name, active.endsAt, at), kind: 'success', icon: 'circle-check' })] : []))
    scope.element.hidden = !bridge && !privateMode()
    scope.select.disabled = lasts.select.disabled = bridge
    chatGpt.hidden = bridgeSteps.hidden = bridgeCopy.hidden = !bridge
    // Nothing to set up until there is a key that works.
    setUpStep.hidden = !ready || (!bridge && result === 'refused')
    bridgeCheck.hidden = !bridge || !ready
    setButtonUnavailable(doc, bridgeCopy, ready ? null : undefined)
    setButtonUnavailable(doc, copyButton, bridge && !ready ? undefined : null)
    sendButton.hidden = holdsKey.hidden = bridge
    testResult.hidden = bridge
    // Again only after a test that got no answer: a key that works needs none, and one that was refused never will.
    testButton.hidden = bridge || !ready || result !== 'no-answer'
    code.hidden = !setupShown
    showButton.setAttribute('aria-expanded', String(setupShown))
    const shown = setup()
    bridgeSteps.replaceChildren(...(bridge ? [...shown.steps, ...shown.notes].map(text => h(doc, 'li', '', {}, [text])) : []))
    code.setAttribute('aria-label', bridge ? 'ChatGPT bridge settings without a key' : `Setup for ${shown.title}, key hidden`)
    code.replaceChildren(...maskKey(setupToCopy(shown), active?.token ?? AGENT_KEY_PLACEHOLDER).split('\n').map((line) => h(doc, 'span', 'fp-ask-code-line', {}, [line])))
    testResult.replaceChildren(...(result === null ? [] : [
      resultLine(doc, result === 'works' ? keyWorks(placeName, serverName) : result === 'refused' ? ASK_COPY.refused : noAnswer(serverName), result === 'works'),
    ]))
    const keys = keysInForce(members, at)
    // A key whose account is no longer let in opens nothing. Nothing here would turn it off for good, so it is shown as
    // stopped, with no Turn off.
    const stopped = stoppedKeys(members, at)
    // Not hidden with the steps: a key made before works again once access is on, so it can be turned off meanwhile.
    keysPart.hidden = keys.length + stopped.length === 0
    keysPart.replaceChildren(
      h(doc, 'h2', 'fp-t-heading fp-h-section', {}, [keysFor(placeName)]),
      fpList(doc, [...keys.map((held) => {
        if (!isOwner()) return fpRow(doc, { title: held.name, trailing: { kind: 'value', text: endsWhen(held.endsAt, at) } })
        const off = fpButton(doc, { label: ASK_COPY.turnOff, kind: 'text', onClick: () => { void turnOff(held) } })
        off.setAttribute('aria-label', `${ASK_COPY.turnOff} ${held.name}`)
        return fpRow(doc, { title: held.name, secondary: endsWhen(held.endsAt, at), trailing: { kind: 'control', element: off } })
      }), ...stopped.map((held) => fpRow(doc, { title: held.name, unavailable: stoppedKey(serverName) }))], keysFor(placeName)),
      ...(isOwner() ? [] : [h(doc, 'p', 'fp-t-secondary fp-ask-owner', {}, [keysLine()])]),
    )
  }

  const showAccess = (answer: AgentAccess): void => {
    steps.hidden = answer !== 'on'
    access.hidden = answer === 'on'
    // As the server refuses a private key (POST /worlds/:slug/members): for a world in no named Place.
    const unnamed = filedIn === undefined ? host.projectId === 'proj-default' : !filedIn || filedIn === 'proj-default'
    if (answer === 'on' && privateMode() && unnamed) {
      steps.hidden = true
      access.hidden = false
      access.replaceChildren(fpErrorCard(doc, { message: 'Move the scan to a named Place before making a private key.', tone: 'neutral' }))
    } else if (answer === 'off') {
      // Whoever runs the server can turn access on while this page is open, so it can be asked again from here.
      const card = fpDetailsCard(doc, { message: accessOff(serverName), details: '', words: { tryAgain: SHARE_COPY.tryAgain, details: ASK_COPY.details }, tryAgain: checkAgain, tone: 'neutral' })
      card.text.replaceChildren('The setting is ', h(doc, 'span', 'fp-ask-setting', {}, [ASK_COPY.setting]), '.')
      card.element.id = 'ask-off'
      access.replaceChildren(card.element)
    } else if (answer === 'sign-in') {
      access.replaceChildren(fpErrorCard(doc, { message: accessSignIn(serverName), tone: 'neutral' }))
    } else if (answer === 'unreachable') {
      access.replaceChildren(fpErrorCard(doc, { message: cantReach(serverName), actions: [smallTryAgain()] }))
    }
    draw()
  }
  const checkAgain = (): void => {
    access.replaceChildren(h(doc, 'span', 'fp-spin', { 'aria-hidden': 'true' }))
    void open()
  }
  const smallTryAgain = (): HTMLButtonElement => {
    const button = fpButton(doc, { label: SHARE_COPY.tryAgain, onClick: checkAgain })
    button.classList.add('is-small')
    return button
  }

  const readPlace = async (): Promise<void> => {
    const [links, at, signIn] = await Promise.all([
      host.request('GET', `/worlds/${world}/share`),
      host.request('GET', `/worlds/${world}`),
      serverSignInOn(),
    ])
    signInOn = signIn
    if (links?.ok) share = await links.json().catch(() => null) as PlaceShare | null
    const read = at?.ok ? await at.json().catch(() => null) as WorldProject | null : null
    if (read && read.projectId !== undefined) filedIn = read.projectId
    // A key made while this was on its way is kept.
    if (read && Array.isArray(read.members)) members = key && !read.members.some((member) => member.memberId === key!.memberId) ? [...read.members, ...members.filter((member) => member.memberId === key!.memberId)] : read.members
  }
  const open = async (): Promise<void> => {
    const [answer] = await Promise.all([probeAgentAccess(testEndpoint), readPlace()])
    if (page.open) showAccess(answer)
  }
  draw()
  void open()
  return page
}

/** A numbered step: the number in a ring, the heading and what it holds. */
function step(doc: Document, number: number, title: string, body: readonly HTMLElement[]): HTMLElement {
  const heading = h(doc, 'h2', 'fp-ask-step-title', { id: uid('fp-ask-step') }, [title])
  return h(doc, 'section', 'fp-ask-step', { 'aria-labelledby': heading.id }, [
    h(doc, 'span', 'fp-ask-step-n', { 'aria-hidden': 'true' }, [String(number)]),
    heading,
    h(doc, 'div', 'fp-ask-step-body', {}, [...body]),
  ])
}

/** One sentence under a button: a check in Success when it worked, the inline error's look when it didn't. */
function resultLine(doc: Document, text: string, good: boolean): HTMLElement {
  return h(doc, 'p', good ? 'fp-ask-ok' : 'fp-field-error', { role: good ? 'status' : 'alert' }, [
    iconEl(doc, good ? 'circle-check' : 'circle-alert', 16),
    h(doc, 'span', '', {}, [text]),
  ])
}

/** A field that opens the phone's own list of choices. */
function selectField(doc: Document, label: string, choices: ReadonlyArray<{ value: string, label: string }>, chosen: string): { element: HTMLElement, select: HTMLSelectElement } {
  const select = h(doc, 'select', 'fp-input-el fp-select-el', { id: uid('fp-select') }, choices.map((choice) => {
    const option = h(doc, 'option', '', { value: choice.value }, [choice.label])
    if (choice.value === chosen) option.setAttribute('selected', '')
    return option
  }))
  select.value = chosen
  const element = h(doc, 'div', 'fp-field', {}, [
    h(doc, 'label', 'fp-field-label', { for: select.id }, [label]),
    h(doc, 'div', 'fp-input is-select', {}, [select, iconEl(doc, 'chevron-down', 20)]),
  ])
  return { element, select }
}
