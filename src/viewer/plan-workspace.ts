const icons = {
  edit: 'M3 4H13M3 4V20H20V11M9 15l1-4 9-9 3 3-9 9-4 1Z',
  undo: 'M8 4 3 9l5 5M4 9h10a6 6 0 0 1 0 12',
  redo: 'M16 4l5 5-5 5M20 9H10a6 6 0 0 0 0 12',
  close: 'M5 5l14 14M19 5 5 19',
  editTool: 'm5 3 15 10-7 1-4 7Z',
  pan: 'M4 12V9a1.5 1.5 0 0 1 3 0v3-7a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-3a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7c-4 0-7-4-8-10Z',
  snap: 'M4 4h5v10a3 3 0 0 0 6 0V4h5v10a8 8 0 0 1-16 0ZM4 9h5m6 0h5',
  door: 'M3 21h18M6 21V3h12v18M9 12h1',
  window: 'M4 4h16v16H4ZM12 4v16M4 12h16',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  compare: 'M12 2v20M9 5H3v14h6m6 0h6V5h-6',
  plan: 'M3 3h18v18H3ZM12 3v8h9M7 11H3',
  cube: 'm12 2 10 5v10l-10 5-10-5V7ZM2 7l10 5 10-5M12 12v10',
  download: 'M12 2v13m-5-5 5 5 5-5M4 15v6h16v-6',
}
const icon = (name: keyof typeof icons) =>
  '<svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' +
  icons[name] +
  '"/></svg>'
const tool = (name: keyof typeof icons, label: string, small = false) =>
  '<button type="button" class="pr-tool pr-' +
  (name === 'editTool' ? 'edit' : name) +
  '" title="' +
  label +
  '" aria-label="' +
  label +
  '">' +
  icon(name) +
  (small ? '' : '<span>' + label + '</span>') +
  '</button>'

export function workspace() {
  return `
    <header>
      <div class="pr-title">${icon('edit')}<div><h2>Floor plan</h2><p class="pr-dim"></p></div></div>
      <div class="pr-modes">${tool('plan', '2D')}${tool('cube', '3D')}</div>
      <div class="pr-history">${tool('undo', 'Undo', true)}${tool('redo', 'Redo', true)}${tool('close', 'Close', true)}</div>
    </header>
    <div class="pr-layout">
      <div class="pr-desk">
        <div class="pr-bar" role="group" aria-label="Plan tools">
          ${tool('editTool', 'Edit')}${tool('pan', 'Pan')}${tool('snap', 'Snap')}
          <i></i>${tool('door', 'Door')}${tool('window', 'Window')}${tool('compare', 'Original')}
        </div>
        <canvas class="pr-drawing" aria-label="Editable plan. Drag a corner, wall or opening. Numeric fields are available in the inspector."></canvas>
        <canvas class="pr-model" hidden aria-label="3D floor plan. Drag to orbit."></canvas>
        <div class="pr-zoom">${tool('minus', 'Zoom out', true)}<output>100%</output>${tool('plus', 'Zoom in', true)}${tool('fit', 'Fit plan', true)}</div>
        <p class="pr-mode-hint"></p>
      </div>
      <aside class="pr-inspector">
        <div class="pr-controls">
          <label class="pr-pick">Selection<select class="pr-select"></select></label>
          <p class="pr-hint"></p>
          <div class="pr-row pr-position">
            <label>X (m)<input type="number" step=".01" class="pr-x"></label>
            <label>Y (m)<input type="number" step=".01" class="pr-y"></label>
          </div>
          <div class="pr-row pr-edge">
            <label>Length (m)<input type="number" min=".03" step=".01" class="pr-length"></label>
            <label>Shift (m)<input type="number" step=".01" class="pr-shift"></label>
          </div>
          <label class="pr-attach">Host wall<select class="pr-wall"></select></label>
          <div class="pr-attach pr-row">
            <label>Start (m)<input type="number" step=".01" min="0" class="pr-offset"></label>
            <label>Width (m)<input type="number" step=".01" min=".03" class="pr-width"></label>
          </div>
          <div class="pr-row"><button class="pr-apply">Move corner</button><button class="pr-remove">Remove</button></div>
          <div role="status" aria-live="polite"></div>
          <label class="pr-section"><input type="checkbox" checked><span></span></label>
          <span class="pr-warning" hidden></span>
        </div>
        <div class="pr-more"></div>
      </aside>
    </div>
    <footer>
      <span>Editing a copy · Original scan preserved</span>
      <div class="pr-formats">${icon('download')}<button data-file="json">JSON</button><button data-file="svg">SVG</button>
      <button data-file="dxf">DXF</button><button data-file="ifc">IFC4</button></div>
    </footer>`
}
