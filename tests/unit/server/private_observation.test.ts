import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SceneGraph, SceneGraphNode, SceneObservation } from '../../../src/world/scene-graph.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { observationSnapshot, observationSource } from '../../../server/space_publish.ts'

const choice = { thingId:'lamp',scanId:'first',objectId:'source',room:'Workshop',alias:'Desk light',spatial:false }
const first:SceneObservation = {
  scanId:'first',objectId:'source',targetId:'private',position:{x:1,y:2,z:3},
  capturedAt:'2026-12-10T10:00:00Z',source:'manual',confidence:0.9,metric:true,placed:true,stale:false,
  sourceView:{file:'hidden.jpg',imageSha256:'a'.repeat(64),bboxPx:[1,2,3,4]},
}
const lamp = {
  thingId:'lamp',id:'node',label:'Lamp',position:{x:4,y:5,z:6},
  earthPosition:{lng:1,lat:2,approximate:true,placementAccuracyM:3},
  observations:[first,{...first,scanId:'other',source:'hidden'}],
} as unknown as SceneGraphNode
const world = {name:'hidden house',worldId:'hidden',localFrame:{}} as unknown as WorldProject
const graph = (node=lamp)=>({version:'hidden',nodes:[node,{...lamp,thingId:'hidden',label:'hidden'}]} as unknown as SceneGraph)
const evidence = [{scanId:'first',simulated:true,capturedAt:null,frames:[]}]

test('one approval is separate from the whole Place, including when the reply is lost',()=>{
  const result = observationSnapshot(world,graph(),evidence,choice)!
  assert.equal(result.simulated,true)
  assert.deepEqual(result.sightings,[])
  assert.equal(result.name,'Lamp')
  assert.deepEqual(result.objects,[{id:'lamp',label:'Lamp',position:null,geo:null,observations:[{
    scanId:'first',objectId:'source',capturedAt:first.capturedAt,confidence:0.9,source:'manual',
    observedLabel:'Desk light',room:'Workshop',
  }]}])
  assert.doesNotMatch(JSON.stringify(result),/hidden|private|other|frameHash|\.jpg|bbox|box/)
  const own={source:'main',revision:5,id:'whole'}
  const single=observationSource(own,result)
  assert.equal(single.revision,0)
  assert.notEqual(single.source,own.source)
  assert.deepEqual(single,observationSource({...own,revision:7},result))
  assert.notEqual(single.source,observationSource(own,{...result,name:'New label'}).source)
  assert.equal(own.revision,5)
})

test('single approval never borrows another sighting’s coordinates or includes unreviewed objects',()=>{
  const approval={...choice,spatial:true}
  const pick=(node:SceneGraphNode)=>observationSnapshot(world,graph(node),evidence,approval)
  const multiple=pick(lamp)!.objects[0]!
  assert.equal(multiple.geo,null)
  assert.deepEqual(multiple.position,[1,2,3])
  const single=pick({...lamp,observations:[first]})!.objects[0]!
  assert.equal(single.geo?.lat,2)
  for (const field of ['reviewRequired','stale','temporal']) assert.equal(pick({...lamp,[field]:true}),null)
  assert.equal(pick({...lamp,observations:[{...first,stale:true}]}),null)
  assert.equal(pick({...lamp,observations:[first,first]}),null)
  assert.equal(observationSnapshot(world,graph(),[],approval),null)
  for (const bad of [undefined,null,{}, {...choice,objectId:'wrong'},{...choice,spatial:'yes'},{...choice,room:'<room>'}]) {
    assert.equal(observationSnapshot(world,graph(),evidence,bad),null)
  }
})
