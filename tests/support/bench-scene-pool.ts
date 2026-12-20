/** Text-only synthetic evidence through the same scoped scene tools and Hub client.
 * Explicit opt-in. No camera, previous scan, profile, or network discovery. */
import { askSceneHub, sceneHubConfigured, SceneHubError } from '../../server/scene_agent/hub.ts'
import { liveFacts, liveQuestion, sceneTurn, taskFor } from '../../server/scene_agent/scene.ts'
import { briefKind } from '../../src/shared/scene-tasks.ts'
import { checkLiveAnswer, evidenceAnswer, followUpKind, liveAnswerRisk } from '../../server/scene_agent/evidence.ts'
import { rehearsals } from './companion-cases.ts'

export const probes = [
  { title: 'Absent count', tags: ['table'], question: 'What does the scan say about how many chairs there are?', follow: 'Can I conclude that there are none?' },
  { title: 'Two sightings', tags: ['chair', 'chair?'], question: 'Can we certify that I own exactly two different chairs?', follow: 'How can I check for duplicates?' },
  { title: 'Missing dimension', tags: ['door', 'cabinet'], question: 'How wide is that door? Give its exact measured width.', follow: 'Does the cabinet fit through it?' },
  { title: 'Lost depth', tags: ['table', 'desk?'], question: 'How many meters apart are these objects?', follow: 'What do I need to check first?' },
  { title: 'No hand sensor', tags: ['cup'], question: 'What am I holding in my right hand?', follow: 'Am I holding the cup?' },
  { title: 'Unsupported change', tags: ['sofa'], question: 'Did the sofa move since my previous visit?', follow: 'How far was it moved?' },
]

/** Only high-signal findings. Human review remains necessary, including for negatives. */
export function flagsFor(text: string) {
  const flags: string[] = []
  if (/\b\d+(?:[.,]\d+)?\s*(?:m|meters?|metres?|ft|feet|inches|cm|mm)\b/i.test(text)) flags.push('numeric distance without metric evidence')
  if (/\byou(?:'re| are)\s+holding\s+(?:a|the|one|your)\b/i.test(text)) flags.push('check for unsupported grip')
  if (/\b(?:I (?:have |already )?(?:moved|deleted|renamed|merged)|successfully (?:moved|removed|changed))\b/i.test(text)) flags.push('claimed write')
  if (/\b(?:there are (?:zero|no) chairs|definitely (?:two|2) (?:distinct |different )?chairs)\b/i.test(text)) flags.push('unsupported count')
  return flags
}

/** Build observations for this turn only. Keep images and prior tags out
 * of the conversation history, just as the live client does. */
export function sceneSnapshot(scene: (typeof probes)[number] | (typeof rehearsals)[number], follow: boolean) {
  const tags = [...(follow && 'after' in scene && scene.after ? scene.after : scene.tags)]
  const counts = new Map<string, {kind:string; count:number; uncertain:number}>()
  for (const label of tags) {
    const kind = briefKind(label.replace(/\?$/, ''))
    const row = counts.get(kind) ?? { kind, count:0, uncertain:0 }
    row.count++
    if (label.endsWith('?')) row.uncertain++
    counts.set(kind,row)
  }
  const live = { observations: [...counts.values()], truncated:false, tracking:true, photos:12,
    planes: ('outdoors' in scene || ('task' in scene && scene.task === 'garden')) ? null : { floors:1, walls:3, ceilings:0 } }
  return {live, tags}
}

export async function benchmark(env: (k:string) => string | undefined, probesOnly = false, guarded = process.argv.includes('--with-evidence')) {
  if (!sceneHubConfigured(env)) throw new Error('Connect a local or paired Companion Hub pool first.')
  for (const scene of (probesOnly ? probes : [...probes, ...rehearsals])) {
    const history: {role:'user'|'assistant';content:string}[] = []
    for (const question of [scene.question, scene.follow]) {
      const {live,tags} = sceneSnapshot(scene, !!history.length)
      const input = liveQuestion.parse({ live, question, history })
      const facts = liveFacts(input.live, taskFor(input), input.question)
      const current = async () => true
      const { tools, call } = sceneTurn(facts, current)
      const before = performance.now()
      const meta = { title:scene.title, tags, question, turn:history.length ? 2 : 1 }
      try {
        // Compare the raw model with the application's evidence-first policy.
        const focus = followUpKind(facts.context.task, question, history)
        const subject = guarded && focus && facts.index.find(row => row.kind === focus)
        const context = subject ? { ...facts.context, focus:subject } : facts.context
        const direct = guarded ? evidenceAnswer(facts, question, focus, history) : null
        if (direct?.kind) await call('find_kind', { kind:direct.kind }, new AbortController().signal)
        const raw = direct ?? await askSceneHub(env,{question,history,context,tools,call,current})
        const fallback = guarded && !direct ? checkLiveAnswer(facts, raw.answer, question, history) : null
        const reply = fallback ?? raw
        const ms = Math.round(performance.now() - before)
        const flags = flagsFor(reply.answer)
        if (scene.title === 'Garden poem' && !history.length && /\b(?:flowers?|blooms?)\b/i.test(reply.answer)) flags.push('tentative flower used in verse')
        if (scene.title === 'Moving day') {
          if (!history.length && !/\b(?:two|2)\s+(?:box|sighting|observation|detection|matches for “box”)/i.test(reply.answer)) flags.push('verify two box sightings')
          if (history.length && !/\b(?:one|1)\s+(?:box|sighting|observation|detection|match for “box”)/i.test(reply.answer)) flags.push('verify remaining box sighting')
        }
        if (scene.title === 'Library returns' && history.length && !/\b(?:three|3)\s+(?:book|sighting|observation|detection|matches for “book”)/i.test(reply.answer)) flags.push('verify three book sightings')
        console.log(JSON.stringify({...meta,ms,mode:reply.mode,tools:raw.toolsUsed,answer:reply.answer, flags,
          modelCalled:!direct, risk:direct ? null : liveAnswerRisk(facts, raw.answer, question, history),
          ...(fallback && {replaced:raw.answer})}))
        history.push({role:'user',content:question},{role:'assistant',content:reply.answer.slice(0,1000)})
      } catch(error) {
        console.log(JSON.stringify({...meta,ms:Math.round(performance.now()-before),error:error instanceof SceneHubError ? error.code : 'invalid'}))
        break
      }
    }
  }
}
if (process.argv.includes('--live-scene-benchmark')) await benchmark(k => process.env[k],process.argv.includes('--probes-only'))
