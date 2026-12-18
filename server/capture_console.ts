/** The console is served by the API even on a headless install. All private
 * values arrive through the caller's session. Never interpolate a record into HTML. */
export const consoleHtml = `<!doctype html>
<html lang="en"><head><title>Capture status · Companion Scan</title>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f8f6;color:#102b31;font:16px/1.5 system-ui,sans-serif}
main{max-width:1080px;margin:auto;padding:32px 24px 72px}
header,nav,.head,.stage{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:space-between}
header{border-bottom:1px solid #c9d9d3;padding-bottom:20px}
a,button{color:#095948;font-weight:600}a{text-underline-offset:4px}
button,select{font:inherit;background:#fff;border:1px solid #a4c1b5;border-radius:9px;padding:9px 14px;cursor:pointer;min-height:44px;max-width:100%}
button:hover{background:#e5f6ee}button:disabled{opacity:.6;cursor:wait}
h1{font-size:clamp(31px,5vw,48px);letter-spacing:-.04em;margin:28px 0 4px}
h2{font-size:21px;margin:26px 0 10px}small,p{color:#44616a}p{margin:5px 0 14px}
section{background:white;border:1px solid #d8e4df;padding:20px;border-radius:14px;margin-top:14px}
section h2{margin-top:0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:10px}
.unit{background:#f1f6f4;border-radius:10px;display:grid;padding:12px 14px;gap:3px;overflow-wrap:anywhere}
strong{font-size:18px;font-weight:620}.warning{background:#fff0d6;color:#6b4212}.ready{color:#0d5b43;background:#e0f7ed}
.stage{padding:11px 0;border-top:1px solid #e2ebe7}.stage span{flex:1 1 155px;overflow-wrap:anywhere}
.stage button{color:#173a31}.brand{letter-spacing:.12em;font-size:13px;font-weight:700}.pill{color:#19654b}
#note{margin-top:14px}footer{margin:24px 0;font-size:14px}#update{font-variant-numeric:tabular-nums}
@media(max-width:620px){#metrics .stage{display:grid;gap:3px}#metrics .stage span{font-weight:600}select{appearance:none;width:100%;color:#113833}main{padding:20px 14px}section{padding:14px}.grid{grid-template-columns:1fr 1fr}.unit{padding:10px}strong{font-size:16px}}
</style></head><body><main>
<header><div class="brand">COMPANION <span class="pill">SCAN</span></div><nav><a href="/">Open Scan</a><a href="/viewer.html">Editor</a><button id="refresh">Refresh</button></nav></header>
<h1>Capture status</h1><div id="update" role="status">Checking this server…</div>
<section><h2>Server and storage</h2><div id="setup" class="grid"></div></section>
<h2>Your recent walks</h2><select id="walks" aria-label="Select a walk"></select>
<section id="detail" hidden><h2>Saved data</h2><div id="data" class="grid"></div><p id="note"></p><h2>Processing</h2><div id="stages"></div></section>
<section id="owner" hidden><h2>Compute pool</h2><div id="workers" class="grid"></div><p id="replies"></p><div id="metrics"></div>
<small>Timing covers the latest 256 requests per stage, including failures. Worker slots reflect configured destinations and recent activity, not a live hardware probe.</small></section>
<footer><a href="/api/scan/v1">API discovery</a> · <a href="/api/scan/v1/openapi.json">OpenAPI</a></footer>
</main><script src="/capture/console.js"></script></body></html>`

export const consoleJs = `'use strict'
const el = id => document.getElementById(id)
const line = (tag, content, style) => {
  const n=document.createElement(tag)
  if(style)n.className=style
  n.textContent=content
  return n
}
const unit=(title,value,style='')=>{
  const n=line('div','','unit '+style)
  n.append(line('small',title),line('strong',value))
  return n
}
async function api(path,options) {
  const response=await fetch(path,{cache:'no-store',redirect:'error',credentials:'same-origin',...options})
  if(!response.ok)throw new Error(response.status===401?'Sign in to Scan and open this page again.':'Unable to load this result. Refresh to check again.')
  return response.json()
}
let sequence=0
const time = ms=>ms==null?'—':ms<1000?Math.round(ms)+' ms':(ms/1000).toFixed(1)+' s'
function compute(info) {
  const r=info.recognition, s=info.solve
  el('workers').replaceChildren(unit('Recognition slots',r.slots),unit('Extra recognition',r.burst),
    unit('Solve roster',s.roster),...s.workers.map(w=>unit('Worker '+w.slot+' · '+w.stages.join(' / '),w.state,w.state==='cooldown'?'warning':'')))
  el('replies').textContent='Recognition replies since restart · '+r.replies.filtered+' below threshold · '+r.replies.malformed+' invalid · '+r.replies.incomplete+' cut short'
  el('metrics').replaceChildren()
  for(const [label,m] of [['Live recognition',r.live],['Background labels',r.background],['Extra recognition',r.extra],['Remote camera solve',s.colmap],['Remote splat training',s.brush]]) {
    const n=line('div','','stage')
    n.append(line('span',label),line('small',m.inFlight+' active · '+m.complete+' complete · '+m.failed+' failed'),line('small','p50 '+time(m.p50Ms)+' · p95 '+time(m.p95Ms)))
    el('metrics').append(n)
  }
  el('owner').hidden=false
}
function receipt(item) {
  const done=!!item.finishedAt
  const mark=item.syncPoint==='saved'
  const r=item.recognition
  el('data').replaceChildren(unit('Photos on server',item.photos),unit('Room planes',item.planes,item.planes?'ready':''),
    unit('Point and direction',mark?'Saved':item.syncPoint,mark?'ready':'warning'),
    unit('Floor plan',item.planMark?'With point':item.plan,item.planMark?'ready':''),
    unit('Tracking segment',item.measuredEpoch??'Unknown'),
    unit('Recognition',r.total?r.processed+' / '+r.total+' · '+r.status:'No report',r.failed?'warning':''))
  el('note').textContent=!done?'This walk is still open. Finish on the capture device.':
    !mark?'Saved separately. For a shared room, mark the same two floor spots in order on both devices.':
    !item.planMark?'The point is saved. Check the generated plan before combining.':'The plan includes the point. Compare both walls and the arrow in the editor.'
  el('stages').replaceChildren()
  if(!item.stages.length)el('stages').append(line('small','No processing jobs recorded for this walk.'))
  for(const work of item.stages) {
    const n=line('div','','stage')
    n.append(line('span',work.type.replaceAll('-',' ')),line('small',work.status+(work.waitingMs===null?'':' · '+time(work.waitingMs))))
    if(work.retryable){
      const button=line('button','Retry stage')
      button.onclick=async()=>{
        button.disabled=true
        try{
          await api('/capture/receipts/'+encodeURIComponent(item.id)+'/retry',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:work.jobId})})
          await update()
        }catch{button.textContent='Check access or refresh'}
      }
      n.append(button)
    }
    el('stages').append(n)
  }
  el('detail').hidden=false
}
async function update(){
  const token=++sequence, selector=el('walks')
  const prev=selector.value
  try {
    const [status,items]=await Promise.all([api('/capture/status'),api('/capture/receipts')])
    if(token!==sequence)return
    el('setup').replaceChildren(unit('Account','Signed in','ready'),unit('Recognition model',status.modelReady?'Ready':'Unavailable'),
      unit('Camera photo retention',!status.retentionValid?'Check setting':status.retentionDays?status.retentionDays+' days':'No scheduled purge'),
      unit('Solve pool',status.compute.solvePool?'Configured':'Off'))
    selector.replaceChildren(...items.map(x=>new Option(x.source+' · '+(x.startedAt?new Date(x.startedAt).toLocaleString():'Walk')+(x.finishedAt?'':' · open'),x.id)))
    if(!items.length)selector.append(new Option('No walks saved yet',''))
    if(items.some(x=>x.id===prev))selector.value=prev
    const [item,admin]=await Promise.all([selector.value?api('/capture/receipts/'+encodeURIComponent(selector.value)):null,status.admin?api('/capture/admin'):null])
    if(token!==sequence)return
    el('detail').hidden=true
    el('owner').hidden=true
    if(item)receipt(item)
    if(admin)compute(admin)
    el('update').textContent='Checked at '+new Date().toLocaleTimeString()
  }catch(error){
    if(token!==sequence)return
    el('setup').replaceChildren()
    el('detail').hidden=true
    el('owner').hidden=true
    selector.replaceChildren()
    el('update').textContent=error.message
  }
}
el('walks').onchange=update
el('refresh').onclick=update
update()
setInterval(()=>{if(!document.hidden&&!document.activeElement?.matches('select, button'))update()},20000)
`
