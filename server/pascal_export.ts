import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stat, writeFile } from 'node:fs/promises'
import { readBytes } from './fs_util.ts'
import { REPO_ROOT } from './repo-root.ts'
import { REPO_WORKER } from './subprocess.ts'
import { runWithDeadline } from './run_with_deadline.ts'
import type { ReviewPlan } from '../src/shared/floor-plan-review.ts'
import type { OpeningAdjustment } from '../src/shared/pascal-plan.ts'

export function pascalRuntime(): string | null {
  const bin = process.env.SCAN_PASCAL_BUN
  return bin && isAbsolute(bin) ? bin : null
}

/** No session, user ID, room name, photos, tags or full sidecar reach Pascal. */
export async function pascalScene(dir: string, draft: ReviewPlan, adjustments: OpeningAdjustment[]) {
  const bun = pascalRuntime()
  const unavailable = () => Response.json({error:'Pascal export is unavailable. Ask the server owner to enable it or use IFC4.'},
    {status:503,headers:{'Cache-Control':'private, no-store'}})
  if (!bun) return unavailable()
  const worker = fileURLToPath(new URL('scripts/pascal/convert.mjs',REPO_ROOT))
  const input = dir+'/dimensions.json', output = dir+'/room.pascal.json'
  const height = draft.ceilingZ != null && draft.floorZ != null ? draft.ceilingZ-draft.floorZ : draft.ceilingHeightM
  await writeFile(input, JSON.stringify({
    height, adjustments,
    walls: draft.walls.map(w => ({ x1:w.x1, y1:w.y1, x2:w.x2, y2:w.y2,
      base: w.bottomZ ?? draft.floorZ, height: (w.topZ ?? draft.ceilingZ ?? NaN)-(w.bottomZ ?? draft.floorZ ?? NaN) })),
    openings: draft.openings?.map(o => 'topZ' in o && o.wallIndex !== undefined
      ? {kind:o.kind, wall:o.wallIndex+1, width:o.widthM, height:o.topZ-o.bottomZ,
          x:(o.x1+o.x2)/2, z:-(o.y1+o.y2)/2, y:(o.topZ+o.bottomZ)/2} : null) ?? [],
  }),{mode:0o600,flag:'wx'})
  const result = await runWithDeadline(bun, { ...REPO_WORKER,
    args:['--no-install',worker,dir+'/draft.ifc',input,output], cwd: dir, clearEnv:true,
    env:{HOME:dir,TMPDIR:dir,BUN_INSTALL_AUTO:'disable'}, stdout:'piped',stderr:'piped',
  },60_000).catch(()=>null)
  if (!result || result.code !== 0 || result.timeoutReason) return unavailable()
  if ((await stat(output)).size > 32 * 1024 * 1024) {
    return Response.json({error:'Export is too large. Use IFC4.'},{status:413,headers:{'Cache-Control':'private, no-store'}})
  }
  return new Response(await readBytes(output), {headers:{
    'Content-Disposition':'attachment; filename="room.pascal.json"', 'Content-Type':'application/json',
    'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff', 'Content-Security-Policy':"default-src 'none'",
  }})
}
