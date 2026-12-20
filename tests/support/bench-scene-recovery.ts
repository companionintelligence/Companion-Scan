/** Isolated synthetic test process only. Drop the first completed answer at
 * the client boundary, never disconnect or change a shared worker. */
import { askSceneHub, sceneHubConfigured } from '../../server/scene_agent/hub.ts'
import { liveFacts } from '../../server/scene_agent/scene.ts'

type Env = (key: string) => string | undefined
export async function recoveryTrial(env: Env, overlap = false) {
  if (!sceneHubConfigured(env)) throw Error('Connect an authorized Hub pool first.')
  const send = globalThis.fetch
  const workers = new Map<string, number>()
  const attempts: Array<{ ms:number; status:number; worker:number|null }> = []
  const question = 'How many chair sightings in the current walk? Answer with a number only.'
  const context = liveFacts({ tracking:true, planes:null, photos:5, truncated:false,
    observations:[{kind:'chair',count:2,uncertain:1}] }, 'inventory').context
  let checks = 0
  let overlapping: Promise<number | null> | undefined
  const worker = (res: Response) => {
    const node = res.headers.get('X-Hub-Pool-Served-By')
    if (node && !workers.has(node)) workers.set(node, workers.size + 1)
    return node ? workers.get(node)! : null
  }
  const before = performance.now()
  const transport: typeof fetch = async (url, options) => {
    const start = performance.now()
    const res = await send(url, options)
    attempts.push({ status:res.status, ms:Math.round(performance.now()-start), worker:worker(res) })
    if (!res.ok || attempts.length !== 1) return res
    await res.body?.cancel()
    if (overlap) {
      // A single concurrent synthetic turn occupies a slot on a preferred
      // peer. Only the serving headers tell us whether routing changed.
      overlapping = send(url, options).then(async other => {
        await other.body?.cancel()
        return other.ok ? worker(other) : null
      }).catch(() => null)
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    return new Response(null, {status:502})
  }
  try {
    globalThis.fetch = transport
    const result = await askSceneHub(env, { question, context, tools:[], call:async () => { throw Error('unexpected tool') },
      current:async () => { checks++; return true } })
    const [a,b] = attempts
    return { attempts, checks, injected:a?.status===200, ms:Math.round(performance.now()-before),
      differentWorker:a?.worker && b?.worker ? a.worker !== b.worker : null,
      answer:result.answer, overlapWorker:await overlapping }
  } finally {
    globalThis.fetch = send
  }
}
if (process.argv.includes('--live-recovery-benchmark')) {
  console.log(JSON.stringify(await recoveryTrial(k => process.env[k], process.argv.includes('--overlap'))))
}
