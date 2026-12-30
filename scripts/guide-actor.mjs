// Regenerate from an installed Companion-Avatar checkout with tsx:
//   npx tsx scripts/guide-actor.mjs /path/to/Companion-Avatar
// No remote models or runtime dependency on that app. Fit the body clips
// once, retaining only their joint keys and the face targets Scan animates.
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { prune, unpartition } from '@gltf-transform/functions'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import sharp from 'sharp'

if (!process.argv[2]) throw new Error('Supply an installed Companion-Avatar checkout')
const avatar = (path) => resolve(process.argv[2], path)
const source = (path) => import(pathToFileURL(avatar('packages/' + path + '.ts')).href)
const { loadBody, loadClips } = await source('engine/src/motion/testing')
const { bindClip } = await source('core/src/components/scene/avatar/motionLibrary')
const { bipedBodyTracks } = await source('core/src/components/scene/avatar/animationTrackBinding')
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready])
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder })

const models = { oscar: 'Male_Adult_07.navy-02', june: 'Female_Adult_07.hd', iris: 'Female_Adult_02.hd' }
const output = resolve('public/guides')
await mkdir(output, { recursive: true })
for (const [guide, file] of Object.entries(models)) {
  const model = 'avatars/rocketbox/' + file + '.glb'
  const doc = await io.read(avatar('assets/' + model))
  const gltf = doc.getRoot()
  for (const mesh of gltf.listMeshes()) {
    const { targetNames } = mesh.getExtras()
    if (!targetNames) continue
    const keep = (name) => /^AA_VI_|^AK_(03|09|10|19|20|44|45)_/.test(name)
    for (const primitive of mesh.listPrimitives()) {
      primitive.listTargets().forEach((target, i) => {
        if (!keep(targetNames[i])) primitive.removeTarget(target)
      })
    }
    mesh.setWeights(mesh.getWeights().filter((_, i) => keep(targetNames[i])))
    mesh.setExtras({ ...mesh.getExtras(), targetNames: targetNames.filter(keep) })
  }
  for (const texture of gltf.listTextures()) {
    if (texture.getMimeType() !== 'image/webp') continue
    const data = await sharp(texture.getImage()).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 87 }).toBuffer()
    texture.setImage(data)
  }
  const { root } = await loadBody(model)
  const clips = await loadClips('animations/rocketbox/rocketbox-anims-' + (guide === 'oscar' ? 'male' : 'female') + '.glb')
  const bones = new Map(gltf.listNodes().map(node => [node.getName().replaceAll(' ', '_'), node]))
  const accessor = (arr, type) => doc.createAccessor().setType(type).setArray(arr).setBuffer(gltf.listBuffers()[0])
  for (const name of ['idle_breathe', 'talk', 'listen']) {
    const clip = bindClip(clips.animations.find(a => a.name === name), clips.scene, root, name)
    const animation = doc.createAnimation(name)
    for (const track of bipedBodyTracks(clip.tracks)) {
      const [bone, property] = track.name.split('.')
      if (!bones.has(bone)) throw new Error('Missing joint ' + bone)
      const rotation = property === 'quaternion'
      const sampler = doc.createAnimationSampler()
        .setInput(accessor(track.times, 'SCALAR'))
        .setOutput(accessor(track.values, rotation ? 'VEC4' : 'VEC3'))
      animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setSampler(sampler)
        .setTargetNode(bones.get(bone)).setTargetPath(rotation ? 'rotation' : 'translation'))
    }
  }
  await doc.transform(unpartition(), prune({ keepLeaves: true }))
  await io.write(resolve(output, guide + '.glb'), doc)
}
