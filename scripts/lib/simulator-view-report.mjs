// Self-contained navigation for a comparison folder. No server or network requests.
import assert from 'node:assert/strict'

export function viewReport(rooms) {
  for (const room of rooms) {
    assert(/^[A-Za-z0-9_-]+$/.test(room.name), 'Unexpected simulator name')
  }
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Reconstructed room views · Companion Scan</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:32px 4vw 72px;max-width:1320px;background:#061723;color:#f3fbfe;
font:16px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums}
h1{font-size:clamp(32px,4.5vw,53px);letter-spacing:-.045em;line-height:1.08;margin:.28em 0}
h2{letter-spacing:-.02em;margin:0}p{max-width:73ch;color:#bdcfd6}b,a,.accent{color:#91f0cb}a{text-underline-offset:4px}
small{font-size:12px;font-weight:700;letter-spacing:.1em;color:#9ef3d1;text-transform:uppercase}
label,button,select{font:inherit}button,select{border:1px solid #36505e;background:#102e3f;color:inherit;
padding:9px 14px;border-radius:9px;cursor:pointer;min-height:44px}button:hover,button:focus-visible,select:focus-visible{outline:2px solid #9ef3d1}
section{border-top:1px solid #33505e;padding-top:19px;margin-top:22px}
nav,.bar,.legend{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.bar{justify-content:space-between}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:14px 0}
figure{margin:0;min-width:0}figure div{overflow:hidden;border-radius:10px;background:#102e3f}
figcaption{font-size:14px;font-weight:650;margin:0 0 7px;color:#cce1e6}
img{display:block;width:300%}figure:nth-child(2) img{transform:translateX(-33.333333%)}
figure:nth-child(3) img{transform:translateX(-66.666667%)}input{accent-color:#91f0cb;flex:1;min-width:120px}
.legend{color:#adc7d1;font-size:14px;margin-bottom:14px}.legend i{width:16px;height:16px;background:#192f43;
border:1px solid #6b808c;border-radius:4px}.legend i+i,.legend i:last-of-type{background:#482c4a}
.wrap{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}th,td{text-align:right;padding:10px;
border-bottom:1px solid #284551}th:first-child,td:first-child{text-align:left}th{font-size:14px;color:#b8d1df}
td button{min-height:38px;padding:5px 10px;border-color:transparent;background:none;text-align:left}
tr.selected{background:#143449}tr.selected button{color:#91f0cb}.warn{color:#ffbd85}tfoot{font-weight:bold}
@media(max-width:660px){body{padding-top:20px}.grid{grid-template-columns:1fr;gap:14px}select{max-width:100%}.bar{gap:8px}
td:first-child,th:first-child{position:sticky;left:0;background:#061723}td,th{padding:6px;font-size:14px}}
</style>
<header><small>Companion Scan / Meta XR Simulator</small>
<h1>Where extra views fill gaps</h1>
<p>The same virtual room photographed from the left eye. Compare one source photo with up to seven, then check both against a withheld right-eye photograph.</p></header>
<section id="viewer">
<div class="bar"><h2 id="title"></h2><nav>
<select id="room" aria-label="Room"></select><select id="pass" aria-label="Test pass">
<option value="stereo">Paired views</option>${rooms[0]?.revisit ? '<option value="revisit">Return walk</option>' : ''}</select>
</nav></div>
<div class="grid">
<figure><figcaption>Before · Nearest view</figcaption><div><img alt="Nearest camera projection"></div></figure>
<figure><figcaption class="accent">After · Extra views</figcaption><div><img alt="Depth-checked projection"></div></figure>
<figure><figcaption>Withheld · Simulator</figcaption><div><img alt="Right-eye reference"></div></figure>
</div>
<div class="legend"><i></i>Missing colour<i></i>No mesh depth</div>
<nav><button id="prev" aria-label="Previous view">←</button><input id="frame" type="range" aria-label="Camera stop" min="0">
<button id="next" aria-label="Next view">→</button><a id="file">View</a> · <a id="data">Frame data</a></nav>
<p id="stats" aria-live="polite"></p>
</section>
<section><h2>Room results</h2>
<p>Choose a room to see its comparison. Percentages count pixels with usable mesh depth. Error is the mean absolute difference per RGB channel on a 0–255 scale. Orange marks higher overall error after adding colour.</p>
<div class="wrap"><table>
<thead><tr><th>Room</th><th>Views</th><th>Coverage</th><th>Error</th><th>New pixels over 24</th></tr></thead>
<tbody></tbody><tfoot></tfoot>
</table></div></section>
<section><h2>What the test measures</h2>
<p>Both projections use the same measured simulator mesh and the same timing corrections. Extra views only fill gaps. At wider angles a second camera must agree. Both errors include all the pixels each method covered. The paired measurements in <a href="scores.json">scores.json</a> also separate shared pixels, new pixels and the effect of correcting delayed photos.</p>
<p>Only left-eye photographs supply colour. A return walk excludes nearby poses. Repeated views of a single room can share visual details. These checks establish neither physical dimensions nor reconstruction quality on real hardware.</p>
</section>
<script>
const rooms = ${JSON.stringify(rooms).replaceAll('<', '\\u003c')}
const get = id => document.getElementById(id)
const select = get('room'), pass = get('pass'), frame = get('frame')
const pct = (n,d) => d ? (100*n/d).toFixed(1)+'%' : '—'
const mae = (e,n) => n ? (e/(3*n)).toFixed(2) : '—'
const coverage = s => pct(s.before,s.rays)+' → '+pct(s.after,s.rays)
const label = r => r.name.replace(/([a-z])([A-Z])/g, '$1 $2')
rooms.forEach((r,i) => select.add(new Option(label(r), String(i))))
function show() {
  const room = rooms[+select.value], info = room[pass.value]
  const file = room.name+'/'+pass.value+'-'+frame.value+'.jpg'
  document.querySelectorAll('img').forEach(img => img.src=file)
  get('file').href=file
  get('file').textContent='View '+(+frame.value+1)+' / '+info.views
  get('data').href=room.name+'/'+pass.value+'.json'
}
function change() {
  const room=rooms[+select.value], info=room[pass.value], s=info.scores
  frame.max=info.views-1
  frame.value=0
  get('title').textContent=label(room)
  get('stats').textContent='Room coverage '+coverage(s)+'. Added pixels average '+mae(s.addedError,s.added)+
    ' error. '+pct(s.addedBad,s.added)+' of those pixels differ by more than 24.'
  const body=document.querySelector('tbody'), foot=document.querySelector('tfoot')
  body.replaceChildren()
  foot.replaceChildren()
  const all={}
  let count=0
  function cells(row, v, m) {
    for (const value of [v,coverage(m),mae(m.beforeError,m.before)+' → '+mae(m.afterError,m.after),pct(m.addedBad,m.added)])
      row.insertCell().textContent=value
    if (m.beforeError*m.after < m.afterError*m.before) row.cells[3].className='warn'
  }
  rooms.forEach((r,i) => {
    const row=body.insertRow(), b=document.createElement('button'), group=r[pass.value]
    b.textContent=label(r)
    if(r===room)row.className='selected'
    b.onclick=()=>{select.value=i;change();get('viewer').scrollIntoView();select.focus({preventScroll:true})}
    row.insertCell().append(b)
    cells(row,group.views,group.scores)
    for(const [key,value] of Object.entries(group.scores)) all[key]=(all[key]||0)+value
    count+=group.views
  })
  const total=foot.insertRow()
  total.insertCell().textContent='All rooms'
  cells(total,count,all)
  show()
}
select.onchange=pass.onchange=change
frame.oninput=show
function step(by) {
  const n=+frame.max+1
  frame.value=(+frame.value+by+n)%n
  show()
}
get('prev').onclick=()=>step(-1)
get('next').onclick=()=>step(1)
change()
</script></html>`
}
