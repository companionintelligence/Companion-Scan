"""Create a private offline two-photo window annotator for a staged training set."""
import base64
import hashlib
import json
import os
from pathlib import Path
import struct

import cv2
import numpy as np

from . import panes, worker


def _dataset(train, output=None):
    """Hash the exact training bytes used for the previews in manifest order."""
    root = worker.root(train)
    manifest = worker.read(root/'transforms.json', worker.MB)
    doc = json.loads(manifest, object_pairs_hook=worker.unique)
    worker.require(type(doc) is dict and doc.get('camera_model') == 'PERSPECTIVE')
    frames = doc.get('frames')
    worker.require(type(frames) is list and 2 <= len(frames) <= 96)
    images = root/'images'
    worker.require(worker.direct(images) and images.is_dir())
    digest = hashlib.sha256(manifest)
    for index, frame in enumerate(frames):
        panes._camera(frame)
        # Read only the files produced by splat_input._dataset, never a path
        # supplied by a document, nor any image outside the training split.
        name = f'{index:04d}.png'
        worker.require(frame.get('file_path') == 'images/'+name)
        raw = worker.read(images/name, 68*worker.MB)
        worker.require(len(raw) > 32 and raw[:16] == b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' and
                       struct.unpack_from('>II', raw, 16) == (frame['w'], frame['h']) and
                       raw[24] == 8 and raw[25] in (2, 6))
        digest.update(raw)
        if output is not None:
            photo = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_UNCHANGED)
            w, h = frame['w'], frame['h']
            worker.require(photo is not None and photo.shape[:2] == (h, w) and
                           (photo.shape[2] == 3 or np.all(photo[:, :, 3] == 255)))
            preview = photo[:, :, :3]
            if max(w, h) > 1440:
                scale = 1440/max(w, h)
                size = (max(1, round(w*scale)), max(1, round(h*scale)))
                preview = cv2.resize(preview, size, interpolation=cv2.INTER_AREA)
            ok, jpg = cv2.imencode('.jpg', preview, [cv2.IMWRITE_JPEG_QUALITY, 94])
            worker.require(ok)
            if index:
                output.write(',')
            # Only dimensions and re-encoded pixels are embedded. No EXIF,
            # capture names, camera poses or absolute paths enter the page.
            json.dump([w, h, base64.b64encode(jpg).decode('ascii')], output)
    return digest.hexdigest()


def calibration(train: Path) -> str:
    """SHA-256 of transforms.json followed by every corrected training PNG."""
    return _dataset(train)


def write_picker(train: Path, target: Path) -> None:
    """Create a new local HTML file containing private training thumbnails."""
    target = worker.root(target)
    script = _SCRIPT.replace('MAX_PANES', str(panes.MAX_PANES)).replace('PANE_SCHEMA', panes.SCHEMA)
    csp = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode('ascii')
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='\n') as output:
            output.write(_PAGE.replace('SCRIPT_SHA', csp))
            digest = _dataset(train, output)
            output.write('],"calibration":"'+digest+'"}</script>\n<script>'+script+'</script>\n')
    except BaseException:
        target.unlink(missing_ok=True)
        raise


_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-SCRIPT_SHA'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Mark window panes · Companion Scan</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#081920;color:#eff9f9;font:16px/1.5 system-ui,sans-serif;color-scheme:dark}
main{max-width:1550px;margin:auto;padding:clamp(12px,3vw,40px)}
header,.bar,.row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
header{border-bottom:1px solid #325059;padding-bottom:14px}
.local{font-size:14px;color:#72e6c0}h1{font-size:clamp(26px,3vw,40px);margin:24px 0 6px;line-height:1.2}
h2{font-size:19px;margin:0}p{margin:6px 0 16px;color:#c1d4d9;max-width:92ch}
#photos{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:22px}
article,.saved{background:#102932;border:1px solid #325059;border-radius:15px;overflow:hidden;min-width:0}
.bar,.saved{padding:14px}.bar span{font-size:14px;color:#c1d4d9}
select,button{background:#183e48;border:1px solid #4b6871;border-radius:10px;font:inherit;color:inherit;
 min-height:44px;padding:8px 13px;cursor:pointer;font-weight:600;max-width:100%}
button:not(:disabled):hover,select:not(:disabled):hover{border-color:#72e6c0}
button:disabled,select:disabled{opacity:.5;cursor:default}button.primary{background:#74e6c8;color:#082d2c;border-color:#74e6c8}
button:focus-visible,select:focus-visible,.picture:focus-visible{outline:3px solid #ffcb78;outline-offset:-3px}
.viewport{overflow:auto;max-height:66vh;line-height:0;background:#041318;overscroll-behavior:contain}
.picture{position:relative;cursor:crosshair;touch-action:manipulation;user-select:none}
img{width:100%;display:block;-webkit-user-drag:none}.picture svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.mark{position:absolute;pointer-events:none;transform:translate(-50%,-50%);display:grid;place-items:center;
 color:#051923;background:#84ffe1;font:bold 13px system-ui;width:24px;height:24px;border-radius:50%;box-shadow:0 0 0 2px #082631}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin:15px 0}#status{color:#ffdc9a;min-height:24px}
ul{list-style:none;margin:0;padding:0}li{margin-top:12px;padding-top:12px;border-top:1px solid #325059}
small{display:block;margin:14px 0 6px;color:#bbd1d7}
@media(max-width:840px){#photos{grid-template-columns:minmax(0,1fr)}.bar{padding:10px}.viewport{max-height:54vh}}
</style></head>
<body><main>
<header><strong>Companion Scan</strong><span class="local">Offline · Private photos</span></header>
<h1>Mark window panes</h1>
<p>Choose two photos of the same clear pane from different positions. Mark four corners just inside the glass,
clockwise from the top left in each photo. Avoid frames, reflections and objects in front of the glass.</p>
<section id="photos" aria-label="Training photos"></section>
<template id="panel"><article>
<div class="bar"><strong></strong><select></select><button type="button">Zoom in</button><span></span></div>
<div class="viewport"><div class="picture" tabindex="0" role="group">
<img alt="" draggable="false"><svg aria-hidden="true" preserveAspectRatio="none"></svg></div></div>
</article></template>
<small>Frame numbers start at 0. Use Undo to remove the last point. With a photo focused,
use arrow keys to move the marker and Enter to place it. Shift moves faster.</small>
<div class="actions">
<button id="undo">Undo corner</button><button id="clear">Clear current</button>
<button id="add" class="primary">Add pane</button></div>
<p id="status" role="status"></p>
<section class="saved"><div class="row"><h2 id="count"></h2>
<button id="download" class="primary">Download panes.json</button></div><ul></ul></section>
<small>This HTML file includes private photo previews. Keep it private and delete it when finished.
Download your corner coordinates before closing. This page does not save your work.</small>
</main><script id="data" type="application/json">{"photos":["""


_SCRIPT = """
'use strict'
const $ = id => document.getElementById(id)
const {photos, calibration} = JSON.parse($('data').textContent)
const saved = [], historyOfClicks = [], panels = []
const limit = MAX_PANES
const current = () => panels.map(p => ({frame:p.frame, corners:p.points}))
function valid(points) {
  const edges = points.map(([x,y],i) => [points[(i+1)%4][0]-x, points[(i+1)%4][1]-y])
  const turns = edges.map(([x,y],i) => x*edges[(i+1)%4][1]-y*edges[(i+1)%4][0])
  return edges.every(edge => Math.hypot(...edge) >= 4) && turns.every(n => n > 4) &&
    turns.reduce((a,b) => a+b,0) >= 256
}
function warning() {
  if (saved.length >= limit) return 'You have reached the limit of '+limit+' panes.'
  if (panels.some(p => p.points.length !== 4)) return 'Mark four corners in each photo.'
  for (const {frame,corners} of current()) {
    const [w,h] = photos[frame]
    const area = corners.reduce((total,[x,y],i) =>
      total + x*corners[(i+1)%4][1]-y*corners[(i+1)%4][0], 0)/2
    if (!valid(corners) || area > w*h/2)
      return 'Use four distinct clockwise corners around a pane covering at most half the photo.'
    if (saved.some(p => p.views.some(v => v.frame === frame && corners.every(([x,y]) =>
      v.corners.some(([a,b]) => Math.hypot(x-a,y-b) < 3)))))
      return 'This pane has already been added. Clear the current points to start another.'
  }
  return ''
}
function refresh() {
  for (const p of panels) {
    const [w,h] = photos[p.frame]
    p.select.disabled = !!p.points.length
    for (const option of p.select.options)
      option.disabled = panels.some(q => q !== p && q.frame === Number(option.value))
    p.counter.textContent = p.points.length+' of 4'
    p.picture.querySelectorAll('.mark').forEach(m => m.remove())
    p.svg.setAttribute('viewBox','0 0 '+w+' '+h)
    p.svg.replaceChildren()
    const line = document.createElementNS('http://www.w3.org/2000/svg',p.points.length===4?'polygon':'polyline')
    line.setAttribute('points',p.points.map(point => point.join(',')).join(' '))
    line.setAttribute('fill',p.points.length===4?'#51e6c33b':'none')
    line.setAttribute('stroke','#80ffe3')
    line.setAttribute('stroke-width','3')
    line.setAttribute('vector-effect','non-scaling-stroke')
    p.svg.append(line)
    const mark = ([x,y],label) => {
      const m = document.createElement('span')
      m.className = 'mark'
      m.textContent = label
      m.style.left = x/w*100+'%'
      m.style.top = y/h*100+'%'
      p.picture.append(m)
    }
    p.points.forEach((v,i) => mark(v,i+1))
    if (p.cursor) mark(p.cursor,'+')
  }
  const issue = warning(), busy = !!historyOfClicks.length
  $('undo').disabled = $('clear').disabled = !busy
  $('add').disabled = !!issue
  $('status').textContent = issue || 'Check that the numbers match across both photos, then add the pane.'
  $('count').textContent = saved.length+' of '+limit+' panes added'
  $('download').disabled = busy || !saved.length
  const list = document.querySelector('ul')
  list.replaceChildren()
  saved.forEach(({views},i) => {
    const row = document.createElement('li'), button = document.createElement('button')
    row.className = 'row'
    row.textContent = 'Pane '+(i+1)+' · Frames '+views.map(v => v.frame).join(' and ')
    button.textContent = 'Delete pane '+(i+1)
    button.onclick = () => {saved.splice(i,1); refresh()}
    row.append(button)
    list.append(row)
  })
}
function makePanel(name,initial) {
  const card = $('panel').content.firstElementChild.cloneNode(true)
  $('photos').append(card)
  const picture = card.querySelector('.picture'), select = card.querySelector('select')
  const img = card.querySelector('img'), zoom = card.querySelector('button')
  const p = {picture,select,svg:card.querySelector('svg'),counter:card.querySelector('span'),
             points:[],frame:initial,cursor:null}
  panels.push(p)
  card.querySelector('strong').textContent = name
  select.setAttribute('aria-label',name+' training frame')
  picture.setAttribute('aria-label',name+' photo. Use arrow keys and Enter to mark a corner.')
  photos.forEach((photo,i) => select.add(new Option('Frame '+i,i)))
  const load = frame => {
    p.frame = frame
    select.value = String(frame)
    p.cursor = null
    img.alt = 'Training frame '+frame
    img.src = 'data:image/jpeg;base64,'+photos[frame][2]
    zoom.textContent = 'Zoom in'
    picture.style.width = '100%'
    picture.parentElement.scrollTo(0,0)
  }
  load(initial)
  select.onchange = () => {
    const id = Number(select.value)
    if (p.points.length || panels.some(q => q !== p && q.frame===id)) select.value=String(p.frame)
    else load(id)
    refresh()
  }
  zoom.onclick = () => {
    const enlarge = picture.style.width === '100%'
    picture.style.width = enlarge?'250%':'100%'
    zoom.textContent = enlarge?'Fit photo':'Zoom in'
  }
  function clamp(x,y) {
    const [w,h] = photos[p.frame]
    return [Math.min(w-.5,Math.max(.5,x)),Math.min(h-.5,Math.max(.5,y))]
  }
  function add(point) {
    if (p.points.length===4 || saved.length===limit || !img.complete || !img.naturalWidth) return
    p.points.push(point.map(n => Math.round(n*1000)/1000))
    p.cursor = null
    historyOfClicks.push(p)
    refresh()
  }
  picture.onclick = e => {
    const box = img.getBoundingClientRect(), [w,h] = photos[p.frame]
    if (box.width && box.height) add(clamp((e.clientX-box.left)*w/box.width,(e.clientY-box.top)*h/box.height))
  }
  picture.onkeydown = e => {
    if (p.points.length===4) return
    const [w,h] = photos[p.frame], [x,y] = p.cursor || [w/2,h/2]
    const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key]
    if (delta) {
      e.preventDefault()
      const step = e.shiftKey?10:1
      p.cursor = clamp(x+delta[0]*step,y+delta[1]*step)
      refresh()
    } else if (e.key==='Enter') {e.preventDefault();add([x,y])}
  }
}
function clearCurrent() {
  for (const p of panels) {p.points=[];p.cursor=null}
  historyOfClicks.length = 0
  refresh()
}
makePanel('First',0)
makePanel('Second',Math.floor(photos.length/2))
$('clear').onclick = clearCurrent
$('undo').onclick = () => {historyOfClicks.pop().points.pop();refresh()}
$('add').onclick = () => {
  if (warning()) return
  saved.push({views:current()})
  clearCurrent()
}
$('download').onclick = () => {
  if (!saved.length || historyOfClicks.length) return
  const text = JSON.stringify({schema:'PANE_SCHEMA', calibration, panes:saved},null,2)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text],{type:'application/json'}))
  link.download = 'panes.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href),30000)
}
refresh()
"""
