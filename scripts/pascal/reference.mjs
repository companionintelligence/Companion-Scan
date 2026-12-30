// Optional local adapter for a trusted Scan reconstruction. No external images,
// room names, original filenames, EXIF, identity or absolute times in the result.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { NodeIO } from '@gltf-transform/core'
import { KHRMaterialsUnlit } from '@gltf-transform/extensions'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { CaptureSessionDescriptorSchema, DeviceMotionTrajectorySchema, PointCloudPayloadSchema, SurfaceMeshPayloadSchema } from '@pascal-app/core/capture'

const coordinateSystem = 'scan-local-y-up-m'
function check(ok, why) { if (!ok) throw Error(why) }
async function bytes(path, max) {
  const s=await stat(path)
  check(s.isFile() && s.size<=max, 'Expected a bounded local file')
  return readFile(path)
}
function rgb(c) {
  check(Number.isFinite(c), 'Invalid colour')
  const value=Math.max(0,Math.min(c,1))
  return Math.round(255 * (value<=.0031308 ? 12.92*value : 1.055*value**(1/2.4)-.055))
}
function vertices(node) {
  const primitive=node?.getMesh()?.listPrimitives()
  check(primitive?.length===1,'One mesh primitive required')
  const p=primitive[0],xyz=p.getAttribute('POSITION'),colors=p.getAttribute('COLOR_0')
  check(xyz && colors && xyz.getCount()===colors.getCount() && xyz.getCount()<=1_000_000,'Expected coloured positions')
  const matrix=new Matrix4().fromArray(node.getWorldMatrix())
  function vertex(id) {
    check(Number.isInteger(id) && id>=0 && id<xyz.getCount(),'Index outside mesh')
    const position=new Vector3().fromArray(xyz.getElement(id,[])).applyMatrix4(matrix).toArray()
    check(position.every(Number.isFinite),'Non-finite coordinate')
    return [position,colors.getElement(id,[]).slice(0,3).map(rgb)]
  }
  return {p,vertex,count:xyz.getCount()}
}
function meshPart(indices,vertex,start) {
  // Pascal caps a surface payload at 20,000 faces. Compact each chunk locally,
  // retaining the face order, winding and every triangle across chunks.
  const count=Math.min(60_000, indices.getCount()-start)
  const map=new Map(), points=[], colours=[], triangles=Buffer.alloc(count*2)
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity]
  for (let i=0;i<count;i++) {
    const key=indices.getScalar(start+i)
    if (!map.has(key)) {
      const [position,c]=vertex(key)
      map.set(key,map.size)
      points.push(...position)
      colours.push(...c)
      for(let j=0;j<3;j++) {
        min[j]=Math.min(min[j],position[j])
        max[j]=Math.max(max[j],position[j])
      }
    }
    triangles.writeUInt16LE(map.get(key),i*2)
  }
  const positions=Buffer.alloc(points.length*2)
  for(let i=0;i<points.length;i++) {
    const axis=i%3,range=max[axis]-min[axis]
    positions.writeUInt16LE(range===0?0:Math.round((points[i]-min[axis])/range*65535),i*2)
  }
  return SurfaceMeshPayloadSchema.parse({
    version:1, coordinateSystem, representation:'quantized-indexed-triangle-mesh',appearance:'camera-vertex-color',
    vertexCount:map.size,faceCount:count/3,boundsMin:min,boundsMax:max,
    positionEncoding:'uint16x3-base64-little-endian',colorEncoding:'uint8x3-base64-srgb',indexEncoding:'uint16x3-base64-little-endian',
    positions:positions.toString('base64'),colors:Buffer.from(colours).toString('base64'),indices:triangles.toString('base64'),
  })
}
export async function reference(glb, keyframes) {
  const data=await bytes(glb,128<<20)
  check(data.toString('ascii',0,4)==='glTF','Expected a binary Scan model')
  const json=JSON.parse(data.toString('utf8',20,20+data.readUInt32LE(12)))
  const meta=json.extras?.roomReconstruction
  check(meta?.scale==='metric' && meta.poseSource==='capture' && Number.isSafeInteger(meta.epoch),'A metric capture with one tracking frame is required')
  check(json.buffers?.length===1 && !json.buffers[0].uri && !json.images?.length, 'Embedded untextured geometry required')
  const doc=await new NodeIO().registerExtensions([KHRMaterialsUnlit]).readBinary(data)
  const streams=[], clocks=[]
  const add=(kind,role,inline)=>streams.push({id:kind+'-'+streams.length,kind,role,availability:'ready',frameId:'room',inline})
  const nodes=doc.getRoot().listNodes()
  const cloud=vertices(nodes.find(n=>n.getName()==='Room points'))
  check(cloud.p.getMode()===0,'Missing point data')
  const positions=[],colors=[]
  for(let i=0;i<cloud.count;i++){
    const [xyz,c]=cloud.vertex(i)
    positions.push(...xyz)
    colors.push(...c.map(v=>v/255))
  }
  add('point-cloud','pointCloud',PointCloudPayloadSchema.parse({coordinateSystem,positions,colors}))
  const mesh=vertices(nodes.find(n=>n.getName()==='Fused depth'))
  const indices=mesh.p.getIndices()
  check(mesh.p.getMode()===4 && indices && indices.getCount() % 3===0 &&
    indices.getCount()===meta.fusedDepth?.triangles*3 && indices.getCount()<=6_000_000,'Missing or inconsistent depth mesh')
  for(let i=0;i<indices.getCount();i+=60000) add('surface-mesh','surfaceMesh',meshPart(indices,mesh.vertex,i))
  if(keyframes){
    const rows=(await bytes(keyframes,16<<20)).toString('utf8').trim().split('\n').map(l=>JSON.parse(l))
    check(rows.length===meta.cameras && rows.length<=10000 && rows.length>=2,'Camera path does not match the capture length')
    const samples=rows.map(({epoch,timestamp,pose,arRunId},index)=>{
      check(epoch===meta.epoch && arRunId===rows[0].arRunId && Number.isFinite(timestamp) &&
        (!index || timestamp>=rows[index-1].timestamp),'Mixed tracking frames or times')
      const p=pose.position,q=pose.rotation
      check([p.x,p.y,p.z,q.x,q.y,q.z,q.w].every(Number.isFinite),'Invalid pose')
      const rotation=new Quaternion(q.x,q.y,q.z,q.w)
      check(Math.abs(rotation.length()-1)<.005,'Invalid rotation')
      const transform=new Matrix4().makeRotationFromQuaternion(rotation.normalize()).setPosition(p.x,p.y,p.z).toArray()
      return {segment:0,timestamp:timestamp-rows[0].timestamp,transform}
    })
    clocks.push({id:'walk',timebase:'milliseconds'})
    add('device-motion','deviceMotion',DeviceMotionTrajectorySchema.parse({coordinateSystem,samples}))
    streams.at(-1).clockId='walk'
  }
  return CaptureSessionDescriptorSchema.parse({schemaVersion:2,sessionId:randomUUID(),state:'ready',clocks,
    coordinateFrames:[{id:'room',convention:coordinateSystem}],streams})
}
if(import.meta.main){
  const [glb,dest,choice,poses]=process.argv.slice(2)
  check(glb && dest && (!choice || (choice==='--same-scan-path' && poses)), 'Use reference.mjs room.glb reference.json [--same-scan-path keyframes.jsonl]')
  const descriptor=await reference(glb,poses)
  await writeFile(dest,JSON.stringify(descriptor),{mode:0o600,flag:'wx'})
  console.log(JSON.stringify({points:descriptor.streams[0].inline.positions.length/3,
    faces:descriptor.streams.reduce((n,s)=>n+(s.inline.faceCount??0),0),poses:descriptor.streams.at(-1).inline.samples?.length??0}))
}
