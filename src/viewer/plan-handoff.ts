import { mountPublishedViewer } from './pascal-viewer.ts'
import { wallElevation } from '../shared/wall-elevation.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { preparePascalPlan, readPlanRevision } from '../shared/pascal-plan.ts'
import type { PlanEdit, ReviewPlan } from '../shared/floor-plan-review.ts'
import { saveFile } from '../shared/save-file.ts'

interface Context {
  dialog: HTMLDialogElement
  filename: string
  source: ReviewPlan
  revision: string
  edits: PlanEdit[]
  active(): boolean
  busy(value:boolean): void
  dirty(): boolean
  saved(): void
  setPlan(plan:ReviewPlan, edits:PlanEdit[]): void
  commit(edit:PlanEdit): void
}

export function planHandoff(c: Context) {
  const {dialog,source,revision,edits}=c
  const stem = c.filename.replace(/\.glb$/, '')
  const region = document.createElement('div')
  region.className='pr-handoff'
  region.innerHTML = `
    <details>
      <summary>Wall height &amp; saved revisions</summary>
      <div class="pr-height">
        <label>Wall<select class="pr-wall-id"></select></label>
        <label>Height (m)<input type="number" min=".1" max="100" step=".001"></label>
        <button class="pr-change">Set height</button>
      </div>
      <p class="pr-measured"></p>
      <div class="pr-elevation"></div>
      <button class="pr-view" hidden>Download wall view</button>
      <div class="pr-versions">
        <label>Revision name<input type="text" maxlength="64" placeholder="Kitchen proposal"></label>
        <button class="pr-save">Save revision</button><button class="pr-open">Open revision</button>
        <input type="file" accept=".json" hidden>
      </div>
      <p>Revisions are files with your edits. Reopen one on the same original floor plan.</p>
      <div role="status"></div>
    </details>
    <details>
      <summary>Pascal Editor</summary>
      <p>Export an editable copy in metres. Conversion runs on your Scan server. No photos or labels are sent to Pascal.</p>
      <p>Assumed thicknesses are 100 mm for walls and 40 mm for panels. Check every opening before use.</p>
      <div class="pr-fits"><ul></ul><label><input type="checkbox">Fit these openings in the copy</label></div>
      <button class="pr-export">Prepare Pascal scene</button>
      <div role="status"></div>
      <button class="pr-get" hidden>Download scene</button>
    </details>`
  dialog.querySelector('.pr-layout')!.after(region)
  const field = <T extends HTMLElement=HTMLElement>(sel:string) => region.querySelector<T>(sel)!
  const wall = field<HTMLSelectElement>('.pr-wall-id')
  const height = field<HTMLInputElement>('input[type=number]')
  const name = field<HTMLInputElement>('input[type=text]')
  const upload = field<HTMLInputElement>('input[type=file]')
  const fit=field<HTMLInputElement>('input[type=checkbox]')
  const change=field<HTMLButtonElement>('.pr-change')
  const info=field('details:first-child [role=status]')
  const report=field('details:last-child [role=status]')
  const get=field<HTMLButtonElement>('.pr-get')
  const prepare=field<HTMLButtonElement>('.pr-export')
  mountPublishedViewer(dialog, prepare.closest("details")!)
  let plan=source, previous='', scene: Blob | undefined
  wall.replaceChildren(...source.walls.map((w,i)=>new Option('Wall '+(i+1)+' · '+Math.hypot(w.x2-w.x1,w.y2-w.y1).toFixed(2)+' m',String(i))))
  const showHeight=()=>{
    const i=wall.selectedIndex, original=source.walls[i], draft=plan.walls[i]
    const low=draft?.bottomZ ?? plan.floorZ, high=draft?.topZ ?? plan.ceilingZ
    const measured=original?.topZ ?? source.ceilingZ
    const view=wallElevation(source,plan,i)
    const download=field<HTMLButtonElement>('.pr-view')
    field('.pr-elevation').innerHTML=view?.svg ?? ''
    download.hidden=!view
    download.onclick=async()=>{
      if(!view || !c.active()) return
      try { await saveFile(document,stem+'-wall-'+(i+1)+'.svg',new Blob([view.svg],{type:'image/svg+xml'})) }
      catch { info.textContent='Could not save the drawing. Try again.' }
    }
    height.value=low==null || high==null ? '' : (high-low).toFixed(3)
    field('.pr-measured').textContent=measured==null || low==null ? 'Original height unavailable.' :
      'Original height '+(measured-low).toFixed(3)+' m. This changes one wall in the copy.'
  }
  wall.onchange=showHeight
  change.onclick=()=>c.commit({kind:'height',wall:wall.selectedIndex,height:height.valueAsNumber})
  function reset() {
    scene=undefined
    get.hidden=true
    report.textContent=''
  }
  fit.onchange=reset
  field('.pr-save').onclick=async()=>{
    const title=name.value.trim()
    if (!title) { info.textContent='Name this revision first.'; name.focus(); return }
    const json=JSON.stringify({format:'companion-plan-revision-v1',name:title,revision,edits})
    c.busy(true)
    try {
      const fileName=title.replace(/[^a-z0-9_-]+/gi,'-').slice(0,64)
      const result=await saveFile(document,stem+'-'+fileName+'.revision.json',new Blob([json],{type:'application/json'}))
      if (c.active() && result!=='left') { c.saved(); info.textContent='Revision exported.' }
    } catch { info.textContent='Could not save this revision. Your edits are still here.' }
    finally { c.busy(false) }
  }
  field('.pr-open').onclick=()=>upload.click()
  upload.onchange=async()=>{
    const file=upload.files?.[0]
    upload.value=''
    if(!file || !c.active()) return
    if(file.size>32*1024){info.textContent='Choose a revision file under 32 KB.';return}
    c.busy(true)
    try {
      const loaded=readPlanRevision(JSON.parse(await file.text()),revision,source)
      if(!c.active() || (c.dirty() && !confirm('Replace unsaved corrections with this revision?'))) return
      c.setPlan(loaded.plan,loaded.edits)
      name.value=loaded.name
      info.textContent='Opened '+loaded.name+'.'
    } catch { info.textContent='Cannot open this revision. Check the file and original plan.' }
    finally { c.busy(false) }
  }
  prepare.onclick=async()=>{
    reset()
    c.busy(true)
    report.textContent='Checking walls and openings…'
    try {
      const response=await fetch(apiUrl('/scans/'+encodeURIComponent(c.filename)+'/floor-plan-review'), {
        method:'POST',headers:{'Content-Type':'application/json'},credentials:apiCredentials(),redirect:'error',
        body:JSON.stringify({format:'pascal',revision,edits,fit:fit.checked}),
      })
      if(!c.active()) return
      if(!response.ok) {
        report.textContent=response.status===409 ? 'The scan changed. Reopen the plan first.' :
          response.status===503 ? 'Pascal export requires the local converter and IFC tools on your Scan server.' :
          'Could not export. Check access, wall heights and the room outline.'
        return
      }
      const blob=await response.blob()
      const graph=JSON.parse(await blob.text())
      if(!c.active()) return
      const m=graph.nodes[graph.rootNodeIds[0]].metadata.companionScan
      if(m.schema!==1) throw Error()
      report.textContent=m.editableWalls+' of '+m.sourceWalls+' editable walls. '+
        (m.sourceOpenings ? m.hosted+' of '+m.sourceOpenings+' openings matched.' : 'No openings in this plan.')+
        (m.meshFallbacks ? ' Mesh copies ('+m.meshFallbacks+').' : '')+
        (m.unmatchedWalls.length ? ' Check walls '+m.unmatchedWalls.join(', ')+'.' : '')+
        (m.separators ? ' Check inferred boundaries ('+m.separators+').' : '')+
        (m.nearbyFaces?.length ? ' Check the assumed thickness at '+m.nearbyFaces.slice(0,3).map((pair:string[])=>pair.join(' and ')).join(', ')+'. Wall bodies may overlap.' : '')+
        (m.changedWalls.length ? ' Geometry changed on walls '+m.changedWalls.join(', ')+'.' : '')+
        (m.unverifiedOpenings.length ? ' Check missing or changed openings '+m.unverifiedOpenings.join(', ')+'.' : '')
      scene=blob
      get.hidden=false
    } catch { report.textContent='Could not prepare the scene. Check your connection and retry.' }
    finally { c.busy(false) }
  }
  get.onclick=async()=>{
    if(!scene || !c.active())return
    try { await saveFile(document,stem+'.pascal.json',scene) }
    catch { report.textContent='Could not save the file. Try Download scene again.' }
  }
  return (next:ReviewPlan,busy:boolean)=>{
    plan=next
    const key=JSON.stringify(edits)
    if(key!==previous){
      previous=key
      reset()
      showHeight()
      info.textContent=''
      fit.checked=false
      const {adjustments}=preparePascalPlan(plan,false)
      field('.pr-fits').hidden=!adjustments.length
      field('ul').replaceChildren(...adjustments.map(a=>{
        const li=document.createElement('li')
        li.textContent='Opening '+a.opening+' · '+(a.kind==='sill'?'raise sill by ':'project onto wall '+a.wall+' by ')+a.mm+' mm'
        return li
      }))
    }
    region.querySelectorAll<HTMLButtonElement|HTMLSelectElement|HTMLInputElement>('button,input,select').forEach(el=>el.disabled=busy)
    field<HTMLButtonElement>('.pr-save').disabled=busy || !revision || !edits.length
    field<HTMLButtonElement>('.pr-open').disabled=busy || !revision
    prepare.disabled=busy || !revision
    if(!revision) report.textContent='Use HTTPS to prepare a scene.'
  }
}
