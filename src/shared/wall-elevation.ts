import { hostWall, type ReviewPlan } from './floor-plan-review.ts'

/** Orthographic wall view in metres, looking from start to end. Omit gaps with
 * no height measurement rather than inventing a doorway. No labels from the file
 * are copied into the SVG. The original is an outline for design comparison. */
export function wallElevation(source: ReviewPlan, plan: ReviewPlan, index: number) {
  const profile = (p: ReviewPlan) => {
    const w = p.walls[index]
    if (!w) return
    const bottom = w.bottomZ ?? p.floorZ, top = w.topZ ?? p.ceilingZ
    if (bottom == null || top == null || !Number.isFinite(bottom) || !Number.isFinite(top) || top <= bottom) return
    const length = Math.hypot(w.x2-w.x1, w.y2-w.y1)
    if (!Number.isFinite(length) || length < .01 || length > 10000 || top-bottom > 10000) return
    return {w,bottom,top,length,height:top-bottom}
  }
  const measured = profile(source), draft = profile(plan)
  if (!draft || !measured) return null
  const {w, bottom, top, length, height} = draft
  const scale = Math.min(368/Math.max(length,measured.length),170/Math.max(height,measured.height))
  const left = 220-Math.max(length,measured.length)*scale/2, base = 203
  const rect = (x:number,y:number,width:number,h:number,style:string) =>
    '<rect x="'+(left+x*scale)+'" y="'+(base-(y+h)*scale)+'" width="'+width*scale+'" height="'+h*scale+'" '+style+'/>'
  let svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 262" role="img" aria-label="Elevation of wall '+(index+1)+' in metres">'+
    '<rect width="440" height="262" fill="#061b26"/>'+
    rect(0,0,length,height,'fill="#143d48" stroke="#b2f2df" stroke-width="2"')
  let omitted=0, count=0
  const along = (x:number,y:number) => ((x-w.x1)*(w.x2-w.x1)+(y-w.y1)*(w.y2-w.y1))/length
  for (const opening of plan.openings ?? []) {
    if (hostWall(opening) !== index) continue
    if (!('topZ' in opening)) { omitted++; continue }
    const { bottomZ,topZ } = opening
    const a=along(opening.x1,opening.y1), b=along(opening.x2,opening.y2)
    if (![a,b,bottomZ,topZ].every(Number.isFinite) || bottomZ < bottom-.00001 || topZ > top+.00001 ||
        topZ <= bottomZ || Math.min(a,b)<-.00001 || Math.max(a,b)>length+.00001) { omitted++; continue }
    svg+=rect(Math.min(a,b),bottomZ-bottom,Math.abs(b-a),topZ-bottomZ,'fill="#061b26" stroke="#56d8bb" stroke-width="2"')
    count++
  }
  const changed = Math.abs(measured.height-height)>.0001 || Math.abs(measured.length-length)>.0001
  if (changed) svg+=rect(0,0,measured.length,measured.height,'fill="none" stroke="#ffd29c" stroke-width="2" stroke-dasharray="6 4"')
  svg+='<g fill="#e2fff9" font-family="sans-serif" font-size="16" text-anchor="middle">'+
    '<text x="220" y="22">Wall '+(index+1)+' · '+length.toFixed(3)+' × '+height.toFixed(3)+' m</text>'+
    '<text x="220" y="228">'+(changed?'Dashed outline shows the original':'Original dimensions')+'</text>'+
    '<text x="220" y="249" fill="#a5c6cd" font-size="14">Projected view · '+count+' shown · '+omitted+' omitted · Verify on site</text></g></svg>'
  return {svg,count,omitted,changed}
}
