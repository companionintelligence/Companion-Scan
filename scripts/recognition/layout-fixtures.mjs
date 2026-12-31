// Deliberately synthetic room plans and paired test visits in each existing simulation frame.
// No claim about room structure or a second acquisition can be made from the panorama.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { auditLayout, newItem, newDesign, validateDraft } from '../../src/viewer/guide/design.ts';
import { readScanPlan, attachFrame } from '../../src/viewer/guide/plan-attach-file.ts';
const [, , loc, scratch] = process.argv;
const read = (p) => JSON.parse(fs.readFileSync(p));
const id = () => randomUUID().replaceAll('-', '');
const inputs = [];
const catalog = read(new URL('../../public/simulation/environments.json', import.meta.url));
assert.equal(catalog.length, 15);
assert.equal(new Set(catalog.map((row) => row.name)).size, catalog.length);
for (const { name: scene } of catalog) {
  assert.match(scene, /^[A-Za-z0-9_-]+$/);
  const { thingIds, projection } = read(path.join(loc, 'feeds', scene + '.json'));
  const m = read(path.join(loc, 'exports', scene, 'metadata.json'));
  const bytes = fs.readFileSync(path.join(loc, 'exports', scene, 'scan.glb'));
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF', scene);
  assert.equal(bytes.readUInt32LE(8), bytes.length, scene);
  assert.equal(bytes.toString('ascii', 16, 20), 'JSON', scene);
  assert.equal(projection.simulated, true, scene);
  assert(m.detections.length > 0, scene + ' has no positions for the review');
  assert.equal(m.detectionCount, m.detections.length, scene);
  assert.equal(projection.features.length, m.detections.length, scene);
  const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  const objects = m.detections.map((o) => {
    const thing = thingIds[o.objectId];
    const retained = projection.features.find((f) => f.id === thing);
    const n = doc.nodes.find((n) => n.extras?.objectId === o.objectId);
    assert.match(thing, /^thing-sg-[a-f0-9]{32}$/, scene);
    assert.equal(retained?.properties.name, o.label, scene);
    assert.equal(n?.matrix?.length, 16, scene);
    const positionM = [o.worldPos.x, o.worldPos.y, o.worldPos.z];
    for (const [j, v] of n.matrix.slice(12, 15).entries()) assert(Math.abs(v - positionM[j]) < 0.0001);
    return {
      objectId: thing.replace(/^thing-sg-/, ''),
      label: o.label,
      confirmed: true,
      positionM,
      earth: null,
      evidenceId: null,
      accuracyM: null,
    };
  });
  assert.equal(new Set(objects.map((o) => o.objectId)).size, objects.length, scene);
  // The two visits deliberately share a single synthetic pose.
  const common = {
    placeId: id(),
    roomId: id(),
    frameId: id(),
    aligned: true,
    placeName: 'Synthetic comparison',
    roomName: scene,
    revision: 1,
    objects,
  };
  const pair = [1, 2].map((d) => ({
    ...common,
    visitId: id(),
    observedAt: '2026-01-0' + d + 'T00:00:00.000Z',
  }));
  const target = objects.find((o) => ['cabinet', 'chair', 'table'].includes(o.label));
  const item = target
    ? {
        ...newItem(target.label, [target.positionM[0] + 0.25, target.positionM[2]]),
        observedId: target.objectId,
      }
    : newItem('chair', [1, 1]);
  const { x, z } = item;
  const outline = [
    [x - 2, z - 2],
    [x + 2, z - 2],
    [x + 2, z + 2],
    [x - 2, z + 2],
  ];
  const polygon = outline.map(([x, z]) => [x, -z]);
  const walls = polygon.map(([x1, y1], n) => {
    const [x2, y2] = polygon[(n + 1) % polygon.length];
    return { x1, y1, x2, y2 };
  });
  const native = {
    schemaVersion: 1,
    units: 'm',
    frame: 'scan',
    upAxis: 'y',
    rooms: [{ polygon }],
    walls,
    frameId: id(),
    openings: [
      {
        kind: 'window',
        width: 1,
        x1: x - 0.5,
        x2: x + 0.5,
        y1: -z - 2,
        y2: -z - 2,
      },
      {
        kind: 'door',
        width: 1,
        x1: x - 0.3,
        x2: x + 0.7,
        y1: 2 - z,
        y2: 2 - z,
      },
    ],
  };
  const independent = readScanPlan(JSON.stringify(native));
  assert(!('frameId' in independent));
  assert.deepEqual(independent.outlines, [outline]);
  assert.deepEqual(independent.openings, [[x - 0.3, z - 2, x + 0.7, z - 2]]);
  assert(!('frameId' in attachFrame(independent, pair[0], false)));
  const plan = attachFrame(independent, pair[0], true);
  assert.equal(plan.frameId, pair[0].frameId);
  const design = newDesign();
  design.layouts[0].items = [item];
  design.layouts[0].doors = [
    {
      opening: 0,
      hinge: 'start',
      side: 'right',
      travel: 90,
      width: 1,
      height: 2,
      source: 'plan',
    },
  ];
  validateDraft(design);
  const report = auditLayout(design, plan);
  assert.equal(report.swings.length, 1);
  inputs.push({ scene, pair, plan, design });
}
fs.writeFileSync(path.join(scratch, 'inputs.json'), JSON.stringify(inputs));
console.error(
  'Scan layout fixtures',
  inputs.length,
  'existing links',
  inputs.filter((x) => x.design.layouts[0].items[0].observedId).length,
);
