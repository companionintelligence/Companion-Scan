// The editor's left panel as it will be, before anything is painted (docs/factory/31-editor-opening/0001). viewer.html holds
// both panels shut with the rail showing. This marks <html data-left="open"> when the left panel starts open, by the rule
// createEditorPanels follows (src/viewer/editor-layout.ts, startsOpen): as it was left, the rail in a window under 1100 px,
// shut on a phone or on a screen under 500 px tall. It also sets the width it was left at. editor-layout.ts drops both once
// it has drawn the panels itself. tests/unit/node/editor_start.test.ts holds the two rules to the same answers.
;(function () {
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
