import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { loadPlugin, useScene } from '@pascal-app/core'
import { builtinPlugin } from '@pascal-app/nodes'
import { Editor, useViewer, useEditor } from '@pascal-app/editor'
import { renderToStaticMarkup } from 'react-dom/server'
import { Layers, Building2, SquareMousePointer, Map, Container, Orbit, MousePointer2,
  Ruler, Box, PencilRuler, Blocks, Grid2X2, Settings, CircleHelp } from 'lucide-react'
import './style.css'

const plugins = loadPlugin(builtinPlugin)
const root = createRoot(document.getElementById('root'))

// Pascal's default persistence belongs to the host. Only the explicit download
// below leaves this in-memory editing session.
const memoryOnly = async () => {}
function download() {
  const { nodes, rootNodeIds } = useScene.getState()
  if (!rootNodeIds?.length || !nodes[rootNodeIds[0]]?.metadata?.companionScan) return false
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([JSON.stringify({ nodes, rootNodeIds })], { type:'application/json' }))
  link.download = 'reviewed.pascal.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 20000)
  return true
}

function ReviewBar({ level }) {
  const ready = useScene(s => !!s.nodes[level.id])
  const title = useScene(s => s.nodes[level.id]?.name ?? '')
  useEffect(() => {
    if (!ready) return
    useEditor.getState().setPhase('building')
    useViewer.getState().setSelection({ buildingId:level.parentId, levelId:level.id, selectedIds:[] })
    useViewer.getState().setUnit('metric')
    useEditor.getState().setViewMode('2d')
  }, [ready, level])
  if (!ready) return null
  return <header>
    <strong>Companion Scan</strong>
    <label>Level <input aria-label="Level name" value={title} maxLength="80"
      onChange={e => useScene.getState().updateNode(level.id, { name:e.target.value })}/></label>
    <span>Local edits · download before closing</span>
    <button className="savecopy" onClick={download}>Download edited copy</button>
  </header>
}

async function open(file) {
  if (!file || file.size > 32*1024*1024) throw Error('Choose a Scan scene under 32 MB.')
  let raw
  try { raw = JSON.parse(await file.text()) } catch { throw Error('Could not read this JSON file.') }
  const nodes = Object.values(raw?.nodes || {})
  const level = nodes.find(n => n?.type === 'level')
  if (raw?.rootNodeIds?.length !== 1 || raw.nodes?.[raw.rootNodeIds[0]]?.metadata?.companionScan?.schema !== 1 ||
      !level || !nodes.some(n => n?.type === 'wall') || nodes.some(n => raw.nodes[n?.id] !== n)) {
    throw Error('Choose the .pascal.json from Check floor plan.')
  }
  await plugins
  useEditor.getState().setViewMode('2d')
  root.render(<div className="studio">
    <ReviewBar level={level}/>
    <div className="workspace">
      <Editor layoutVersion="v1" projectId={crypto.randomUUID()} onLoad={async () => raw}
        onSave={memoryOnly} onSaveShortcut={download} actionMenuPlacement="bottom"/>
    </div>
  </div>)
}

function Intro() {
  const [err, setError] = useState('')
  return <div id="intro">
    <p>COMPANION SCAN</p>
    <h1>Review a room in Pascal Editor</h1>
    <p>Open a trusted .pascal.json from Scan. Download edits before closing this tab. Check wall heights and thickness on site.</p>
    <input type="file" accept=".json" aria-label="Open Scan scene" onChange={e => {
      const file = e.target.files[0]
      e.target.value = ''
      if (file) open(file).catch(error => setError(error.message))
    }}/>
    <p role="alert">{err}</p>
  </div>
}

// Use local text when a toolbar image is only available from a remote catalog.
const symbols = { site:Map, level:Layers, building:Building2, select:MousePointer2,
  object:Box, orbit:Orbit, orthographic:Grid2X2, rectangle:SquareMousePointer, room:Container,
  dimension:Ruler, tool:PencilRuler, plugin:Blocks, settings:Settings }
document.addEventListener('error', e => {
  const img = e.target
  if (!(img instanceof HTMLImageElement)) return
  const label = img.alt || img.closest('button')?.title || ''
  img.hidden = true
  if (label) {
    const fallback = document.createElement('span')
    fallback.className = 'symbol'
    const Icon = symbols[label.split(' ')[0].toLowerCase()] || CircleHelp
    fallback.innerHTML = renderToStaticMarkup(<Icon size={16}/>)
    fallback.setAttribute('role','img')
    fallback.setAttribute('aria-label',label)
    fallback.title = label
    img.after(fallback)
  }
}, true)
root.render(<Intro/>)
