/** Build an offline, searchable proof from the current tracked screenshots only.
 * The tracked list deliberately excludes local screen recordings, Playwright output and legacy builds.
 */
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, normalize, join, relative } from 'node:path'

const root = 'docs/images/screens'
const series = new Map([
  [root + '/editor', 'Editor & Memory'],
  [root + '/current', 'Screen tour'],
  ['docs/ui-flow/mobile', 'Phone'],
  ['docs/ui-flow/tablet', 'Tablet'],
  ['docs/ui-flow/desktop', 'Desktop'],
  [root + '/devices', 'Device builds'],
  [root + '/browser', 'Browser tools'],
  [root + '/scan-controls', 'Capture controls'],
  [root + '/xr/quest', 'Quest panels'],
  [root + '/xr', 'XR'],
  [root + '/headset', 'Headset editor'],
  [root + '/mapper', 'Mapper'],
])
const files = execFileSync('git', ['ls-files', '-z', '--', root, 'docs/ui-flow'], { encoding: 'utf8' }).split(
  '\0',
)
const captions = new Map()
for (const doc of files.filter((path) => path.endsWith('/README.md'))) {
  const body = readFileSync(doc, 'utf8')
  for (const match of body.matchAll(/!\[([^\]]+)\]\(([^)]+)\)|<img [^>]*src="([^"]+)"[^>]*alt="([^"]+)"/g)) {
    const image = normalize(join(dirname(doc), match[2] || match[3]))
    if (!captions.has(image)) captions.set(image, match[1] || match[4])
  }
}
function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
const cards = []
for (const [folder, title] of series) {
  const paths = files.filter(
    (path) =>
      dirname(path) === folder &&
      (folder !== root + '/headset' || /^0[1-4]-/.test(basename(path))) &&
      /\.(jpg|png)$/.test(path),
  )
  const featured = ['desktop.png', 'meet-june.png', 'top.png', 'answer-iris.png', 'phone.png', 'landscape.png']
  if (folder === root + '/editor') {
    const rank = (path) => {
      const position = featured.indexOf(basename(path))
      return position === -1 ? featured.length : position
    }
    paths.sort((a, b) => rank(a) - rank(b))
  }
  if (!paths.length) throw Error('No tracked images in ' + folder)
  for (const path of paths) {
    if (!lstatSync(path).isFile()) throw Error('Expected a regular image in ' + folder)
    const name = basename(path, extname(path))
    const label = escapeHtml(captions.get(path) || name.replace(/^\d+[-_]/, '').replaceAll(/[-_]/g, ' '))
    const data =
      'data:image/' + (path.endsWith('.png') ? 'png' : 'jpeg') + ';base64,' + readFileSync(path, 'base64')
    cards.push(
      '<button class="card" data-file="' +
        escapeHtml(relative('docs', path)) +
        '"><img loading="lazy" alt="" src="' +
        data +
        '"><span>' +
        escapeHtml(title) +
        '</span><strong>' +
        label +
        '</strong></button>',
    )
  }
}

const output = '.test-run/scan-gallery.html'
mkdirSync(dirname(output), { recursive: true })
writeFileSync(
  output,
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>Companion Scan · Screen atlas</title>
<style>
*{box-sizing:border-box}html{color-scheme:dark}body{margin:auto;max-width:1600px;padding:clamp(12px,4vw,54px);font:16px/1.5 system-ui,sans-serif;background:#071a23;color:#e6f5f7}
h1{font-size:clamp(30px,5vw,60px);letter-spacing:-.045em;margin:0}p{max-width:68ch;margin:8px 0 22px;color:#bed5dd}
span,small{font-size:13px;letter-spacing:.04em;color:#a7efda}nav,header{display:flex;flex-wrap:wrap;gap:10px;align-items:center}nav{position:sticky;top:0;background:#071a23;padding:12px 0 16px}
input,select,button{font:inherit;color:inherit;border:1px solid #456574;background:#113343;border-radius:10px;min-height:44px;padding:8px 14px;cursor:pointer}
input{cursor:text;flex:auto;min-width:0;width:14rem}input::placeholder{color:#b9d2da}button:hover{border-color:#a7efda}button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #ffcd87;outline-offset:2px}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:18px}button.card:not([hidden]){display:grid;grid-template-rows:270px auto 1fr;min-width:0;text-align:left;padding:0 0 16px;overflow:hidden;background:#0e2632;align-content:start}strong,span{display:block;padding:0 16px}span{margin:14px 0 4px}
.card img{width:100%;height:270px;object-fit:contain;display:block;background:#041118}dialog{background:#04151e;color:inherit;border:1px solid #496979;border-radius:12px;padding:12px;width:96vw;max-width:96vw}dialog::backdrop{background:#000d}
dialog img{display:block;margin:auto;width:100%;height:70dvh;object-fit:contain}dialog div{overflow:auto;max-height:70dvh;margin-top:12px}dialog .zoom{height:auto;width:auto;min-width:100%}
#caption{flex:1;min-width:12rem;overflow-wrap:anywhere}#path{overflow-wrap:anywhere;display:block;margin-top:6px}output{min-width:6rem}
@media(max-width:580px){header{gap:6px}#caption{flex-basis:100%;padding:0;font-size:14px}header button{padding:6px 10px}nav{position:static}input,select{width:100%}}
</style></head><body>
<small>COMPANION SCAN &nbsp; / &nbsp; UI REVIEW</small><h1>Screen atlas</h1>
<p>Local examples from the app and its test environments. Phone, tablet and desktop include browser layouts. Device builds include Android emulation, WebKit layouts and Linux. Headsets use simulated sessions or panel renders.</p>
<nav aria-label="Filter screenshots"><select aria-label="Surface"><option value="">All surfaces</option>${[...series.values()].map((t) => '<option>' + escapeHtml(t) + '</option>').join('')}</select>
<input aria-label="Search screenshots" placeholder="Find a screen or guide" type="search"><button id="clear">Reset</button><output aria-live="polite"></output></nav>
<main>${cards.join('\n')}</main>
<dialog aria-labelledby="caption"><header><strong id="caption"></strong><button id="prev" aria-label="Previous image">←</button><button id="next" aria-label="Next image">→</button><button id="zoom" aria-pressed="false">Zoom</button><button id="close" autofocus>Close</button></header><div><img alt=""></div><small id="path"></small></dialog>
<script>
const el=s=>document.querySelector(s), dialog=el('dialog'), picture=el('dialog img'), search=el('input'), group=el('select')
const cards=[...document.querySelectorAll('.card')]
let shown=[], index=0
function filter(){
  const terms=search.value.trim().toLowerCase().split(/\\s+/)
  shown=cards.filter(card=>{
    const text=(card.textContent+' '+card.dataset.file).toLowerCase()
    card.hidden=!!group.value&&card.querySelector('span').textContent!==group.value||terms.some(term=>!text.includes(term))
    return !card.hidden
  })
  el('output').textContent=shown.length?shown.length+' of '+cards.length:'No matches'
}
function display(at){
  index=(at+shown.length)%shown.length
  const card=shown[index]
  picture.src=card.querySelector('img').src
  picture.alt=card.querySelector('strong').textContent
  picture.classList.remove('zoom')
  el('#zoom').setAttribute('aria-pressed','false')
  el('#caption').textContent=picture.alt
  el('#path').textContent=(index+1)+' / '+shown.length+' · docs/'+card.dataset.file
  if(!dialog.open)dialog.showModal()
  picture.parentElement.scrollTo(0,0)
}
group.onchange=search.oninput=filter
el('#clear').onclick=()=>{group.value=search.value='';filter();search.focus()}
cards.forEach(card=>card.onclick=()=>display(shown.indexOf(card)))
el('#prev').onclick=()=>display(index-1)
el('#next').onclick=()=>display(index+1)
el('#close').onclick=()=>dialog.close()
el('#zoom').onclick=()=>el('#zoom').setAttribute('aria-pressed',String(picture.classList.toggle('zoom')))
dialog.onkeydown=e=>{if(e.key==='ArrowLeft')display(index-1);if(e.key==='ArrowRight')display(index+1)}
filter()
</script></body></html>`,
)
console.log('Wrote', cards.length, 'screens to', output)
