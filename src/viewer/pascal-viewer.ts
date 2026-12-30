const published = 'https://editor.pascal.app/viewer/'

/** Accept a public project identifier, never forward a pasted URL or its
 * parameters. The iframe and the message listener share one trusted origin. */
export function publicPascalViewer(input: string) {
  const link = input.trim()
  if (!link.startsWith(published)) return
  const project = /^([a-zA-Z0-9_-]{1,128})\/?$/.exec(link.slice(published.length))?.[1]
  if (!project) return
  const url = new URL(project, published)
  url.searchParams.set('embed', '1')
  url.searchParams.set('camera', 'saved')
  return { project, url }
}

// Pascal exposes a read-only iframe for *published* projects. This path never
// takes a file, posts a message, attaches a session or sends a Scan identifier.
export function mountPublishedViewer(dialog: HTMLDialogElement, section: HTMLElement) {
  const wrap = document.createElement('div')
  wrap.className = 'pr-public-view'
  wrap.innerHTML = `
    <button type="button" aria-expanded="false">Compare with a public Pascal project</button>
    <div hidden>
      <p>Preview contacts Pascal. Only use an already public project. Your scan stays here.</p>
      <label>Public viewer link<input type="url" autocomplete="off" spellcheck="false"
        placeholder="${published}…"></label>
      <button type="button" class="pr-load-view">Preview</button>
      <output aria-live="polite"></output>
    </div>`
  section.append(wrap)
  const toggle = wrap.querySelector('button')!
  const panel = wrap.querySelector('div')!
  const input = wrap.querySelector('input')!
  const message = wrap.querySelector('output')!
  let closeFrame: (()=>void) | undefined
  function clear() {
    closeFrame?.()
    closeFrame = undefined
    message.textContent = ''
  }
  function close() {
    clear()
    input.value = ''
    panel.hidden = true
    toggle.setAttribute('aria-expanded','false')
  }
  toggle.onclick = () => {
    if (!panel.hidden) return close()
    panel.hidden = false
    toggle.setAttribute('aria-expanded','true')
    input.focus()
  }
  input.oninput = clear
  wrap.querySelector<HTMLButtonElement>('.pr-load-view')!.onclick = () => {
    clear()
    const viewer = publicPascalViewer(input.value)
    if (!viewer) {
      message.textContent = 'Paste the public viewer link from editor.pascal.app without extra parameters.'
      return
    }
    const frame = document.createElement('iframe')
    frame.title = 'Published Pascal project'
    frame.referrerPolicy = 'no-referrer'
    frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-pointer-lock')
    message.textContent = 'Opening read-only view…'
    const timer = window.setTimeout(() => {
      message.textContent = 'No reply from Pascal yet. Check that the project is public and the link still works.'
    }, 20000)
    const ready = (e: MessageEvent) => {
      if (e.origin !== viewer.url.origin || e.source !== frame.contentWindow ||
          e.data?.type !== 'pascal:viewer-ready' || e.data.projectId !== viewer.project) return
      window.clearTimeout(timer)
      message.textContent = 'Public project · read only'
    }
    window.addEventListener('message',ready)
    closeFrame = () => {
      window.clearTimeout(timer)
      window.removeEventListener('message',ready)
      frame.remove()
    }
    frame.src = viewer.url.href
    panel.append(frame)
  }
  section.addEventListener('toggle',()=>{ if(!section.hasAttribute('open')) close() })
  dialog.addEventListener('close',close,{once:true})
}
