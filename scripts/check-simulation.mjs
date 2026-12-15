// This reviewed digest is independent of the data under test. Removing a scene,
// moving a tag in both the reference and the projection or replacing an image
// must fail a release until the changed baseline has been checked.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const folder = fileURLToPath(new URL('../public/simulation/', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = readFileSync(join(folder, 'environments.json'), 'utf8').replace(/\r\n/g, '\n');
assert.equal(sha(manifest), '2e105cfb47fd20ff0c0a38b52f86bf37b6333c1e2bfaf8a9582a0b5ca9bdbc87', 'The reviewed simulation baseline changed');
const environments = JSON.parse(manifest);
assert.equal(environments.length, 15);
assert.equal(new Set(environments.map(e => e.name)).size, 15);
const identifiers = new Set();
let near = 0;
for (const env of environments) {
  assert.match(env.name, /^[a-z0-9_]+$/);
  for (const [suffix,expected] of [['.bin',env.gridSha256],['.webp',env.textureSha256]]) {
    const name = env.name + suffix;
    assert.equal(sha(readFileSync(join(folder, name))), expected, 'Damaged simulation asset ' + name);
  }
  assert.ok(env.objects.length > 0);
  assert.equal(env.projection.features.length, env.objects.length);
  for (const obj of env.objects) {
    assert.ok(!identifiers.has(obj.id), 'Duplicate Thing ID ' + obj.id);
    identifiers.add(obj.id);
    const feature = env.projection.features.find(f => f.id === obj.id);
    assert.equal(feature.properties.thingId, obj.id);
    assert.equal(feature.properties.name, obj.label);
    assert.equal(feature.properties.approximate, true);
    assert.equal(feature.geometry.coordinates.length, 3);
    assert.ok(feature.geometry.coordinates.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...obj.ray) - 1) < 1e-5);
    assert.ok(Math.abs(Math.hypot(...obj.position) - obj.rangeM) < 1e-5);
    if (obj.placement === 'hit-test') near++;
    assert.equal(obj.placement, obj.rangeM <= 5 ? 'hit-test' : 'depth');
  }
}
assert.equal(identifiers.size, 55);
assert.equal(near, 27);
console.log('Verified 15 panorama/depth pairs and 55 reviewed anchors (27 simulated hits, 28 offline depth rays).');

// Optional local audit. Only read EXRs with names already present in the pinned catalogue.
if (process.env.SIMULATION_EXR_DIR) {
  const dir = process.env.SIMULATION_EXR_DIR
  const sources = new Set(readdirSync(dir, { withFileTypes: true })
    .filter(file => file.isFile() && /\.exr$/i.test(file.name)).map(file => file.name))
  for (const env of environments) {
    const name = env.name + '.exr'
    assert.ok(sources.delete(name), 'Missing source ' + name)
    assert.equal(sha(readFileSync(join(dir, name))), env.exrSha256, 'Source mismatch for ' + name)
  }
  console.log('Verified ' + environments.length + ' original EXRs. Additional EXRs outside the catalogue: ' + sources.size)
}
