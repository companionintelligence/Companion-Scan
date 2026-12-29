// The editor's left panel as it will be, before anything is painted (docs/factory/31-editor-opening/0001). viewer.html holds
// both panels shut with the rail showing. This marks <html data-left="open"> when the left panel starts open, by the rule
// createEditorPanels follows (src/viewer/editor-layout.ts, startsOpen): as it was left, the rail in a window under 1100 px,
// shut on a phone or on a screen under 500 px tall. It also sets the width it was left at. editor-layout.ts drops both once
// it has drawn the panels itself. tests/unit/node/editor_start.test.ts holds the two rules to the same answers.
;(function () {
  // Register before the link. Chromium can expose a sheet even when the
  // download failed. Replace only this link, once, in the same cascade slot.
  function retryStyles(event) {
    var link = event.target
    if (link.tagName !== 'LINK' || link.rel !== 'stylesheet' || link.getAttribute('href') !== '/styles/app.css') return
    document.removeEventListener('error', retryStyles, true)
    var retry = link.cloneNode(false)
    retry.href = '/styles/app.css?retry=1'
    link.replaceWith(retry)
  }
  document.addEventListener('error', retryStyles, true)
  // A missing dependency fails the entire module graph. A new script tag alone would reuse the failed module.
  // Only an initial navigation can retry automatically. A reload or history traversal always stops here.
  function recoverEditor(event) {
    var script = event.target
    if (!event.isTrusted || script.tagName !== 'SCRIPT' || script.type !== 'module' || !script.src) return
    var entry = new URL(script.src)
    if (entry.origin !== window.location.origin ||
        (entry.pathname !== '/src/viewer/viewer.ts' && entry.pathname !== '/src/viewer/editor-entry.ts' && !/^\/assets\/viewer-[\w-]+\.js$/.test(entry.pathname))) return
    document.removeEventListener('error', recoverEditor, true)
    var navigation = window.performance.getEntriesByType('navigation')[0]
    if (navigation && navigation.type === 'navigate') {
      window.location.reload()
      return
    }
    var status = document.getElementById('loading-text')
    status.textContent = 'The editor could not open.'
    document.querySelector('#loading-overlay .spinner').remove()
    var retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'ed-btn is-fill'
    retry.textContent = 'Try again'
    retry.addEventListener('click', function () { window.location.reload() })
    status.after(retry)
  }
  document.addEventListener('error', recoverEditor, true)
  document.addEventListener('DOMContentLoaded', function () {
    document.removeEventListener('error', recoverEditor, true)
    document.removeEventListener('error', retryStyles, true)
  }, { once: true })
  var is = function (query) { return Boolean(window.matchMedia && window.matchMedia(query).matches) }
  var kept = {}
  try { kept = JSON.parse(window.localStorage.getItem('companion-scan-editor-panels') || '{}') || {} } catch (e) { kept = {} }
  if (is('(max-width: 720px)') || is('(max-height: 500px)')) return
  var left = kept.drawers ? kept.drawers.sidebar : undefined
  if (left === undefined || left === null) left = is('(max-width: 1099px)') ? 'closed' : 'open'
  if (left === 'closed') return
  var root = document.documentElement
  root.setAttribute('data-left', 'open')
  var wide = kept.widths && kept.widths.sidebar
  if (typeof wide === 'number' && isFinite(wide)) root.style.setProperty('--ed-left', Math.min(420, Math.max(280, wide)) + 'px')
})()
