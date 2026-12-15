// Portable controls use only generated geometry. Point SIMULATION_ROOM_DIR
// at local .room.json files to exercise installed simulator assets too.
import assert from 'node:assert/strict';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BoxGeometry } from 'three';

// Chromium can silently discard the eleventh download in a one-second burst.
// Count both room and panorama downloads on the same page, including their JSON files.
const nextDownload = new WeakMap();
export async function download(page, selector) {
  const wait = (nextDownload.get(page) ?? 0) - performance.now();
  if (wait > 0) await delay(Math.ceil(wait));
  const [file] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  nextDownload.set(page, performance.now() + 120);
  try {
    return await readFile(await file.path());
  } finally {
    await file.delete();
  }
}

function control(empty) {
  const tag = empty ? '0' : '1';
  const objectId = '9cf200e1-207d-4b10-824a-68802c333ef2';
  const id = 'sim-quest-' + objectId;
  const cube = new BoxGeometry(1,1,1).translate(0,0,-2);
  const pack = array => Buffer.from(array.buffer).toString('base64');
  return {
    format: 'companion-room/1', room: 'quest', name:'quest_' + tag.repeat(12),
    title: 'Test room', sourceSha256: tag.repeat(64), yaw:0, reachM:.3, cameraOrigin:[0,0,0],
    origin:{lat:1,lon:1,altitude:10},
    objects: empty ? [] : [{id,objectId,anchor:'table-1',label:'Table',position:[0,0,-2],
      quaternion:[0,0,0,1],size:[1,1,1],placement:'scene-volume'}],
    projection:{type:'FeatureCollection',version:'test',features:empty ? [] : [{
      type:'Feature',id,properties:{name:'Table',thingId:id,approximate:true},
      geometry:{type:'Point',coordinates:[1,1.0000180873056697,10.000000315718353]},
    }]},
    positions:pack(cube.attributes.position.array),indices:pack(new Uint32Array(cube.index.array)),
    uv:pack(cube.attributes.uv.array),texture:'UklGRh4AAABXRUJQVlA4TBEAAAAvD8ADAAfQwprUrv+BiOh/AAA=',
  };
}

export async function checkRooms(page, app, onExport) {
  const input = page.locator('#sim-file');
  const output = process.env.SIMULATION_ROOM_REPORT;
  if (output) await mkdir(output, { recursive:true });
  const upload = room => input.setInputFiles({
    name:'test.room.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(room)),
  });
  const previous = await page.inputValue('#sim-environment');
  const bad = control(false);
  bad.indices = Buffer.from(new Uint32Array([0, 1, 9999999]).buffer).toString('base64');
  await upload(bad);
  await page.waitForSelector('#sim-import-error:not(:empty)');
  assert.equal(await page.inputValue('#sim-environment'), previous);
  const files = process.env.SIMULATION_ROOM_DIR;
  const cases = [control(false), control(true)];
  if (files) {
    const names = (await readdir(files)).filter(f => f.endsWith('.room.json')).sort();
    assert.ok(names.length, 'Expected prepared room files in SIMULATION_ROOM_DIR');
    for (const file of names) cases.push(JSON.parse(await readFile(join(files,file),'utf8')));
  }
  for (const room of cases) {
    await upload(room);
    await page.waitForFunction(name => document.body.dataset.simReady === name,room.name);
    assert.equal(await page.locator('#sim-environment option').count(),16);
    assert.equal(await page.locator('#sim-status').isHidden(),true);
    assert.equal(await page.locator('#sim-details').isHidden(),!room.objects.length);
    const ids = await page.locator('[data-sim-thing]').evaluateAll(nodes => nodes.map(el => el.dataset.simThing));
    assert.deepEqual(ids,room.objects.map(o => o.id));
    if (room === cases[0]) {
      // The old panorama can remain bound even when all positions and IDs
      // are right. Sample the known solid colour during the actual draw.
      const pixel = await page.evaluate(() => {
        const gl = document.querySelector('#sim-camera').getContext('webgl2');
        const slider = document.querySelector('#sim-progress');
        slider.dispatchEvent(new Event('input'));
        const rgba = new Uint8Array(4);
        gl.readPixels(gl.drawingBufferWidth >> 1,gl.drawingBufferHeight >> 1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
        return Array.from(rgba);
      });
      assert.ok([38,133,118,255].every((v,i) => Math.abs(v-pixel[i]) < 4), 'Incorrect room texture: ' + pixel);
    }
    if (app === 'scan') {
      const glb = await download(page, '#sim-export');
      const json = await download(page, '#sim-metadata');
      const doc = JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)));
      const side = JSON.parse(json);
      const tags = doc.nodes.filter(n => n.extras?.objectType === 'detection');
      const surface = doc.nodes.find(n => n.extras?.type === 'xr_mesh');
      assert.ok(surface && typeof surface.mesh === 'number');
      const primitive = doc.meshes[surface.mesh].primitives[0];
      assert.equal(doc.accessors[primitive.indices].count,Buffer.from(room.indices,'base64').length/4);
      assert.equal(side.simulation.sourceSha256,room.sourceSha256);
      assert.equal(side.simulation.depth,'simulator-geometry');
      assert.equal(side.detectionCount,room.objects.length);
      assert.equal(tags.length,room.objects.length);
      assert.equal(side.simulated,true);
      for (const o of room.objects) {
        const tag = tags.find(n => n.extras.objectId === o.objectId);
        for (const t of [tag.extras, side.detections.find(d=>d.objectId===o.objectId)]) {
          assert.equal(t.origin,'scene');
          assert.equal(t.placement,o.placement);
          assert.equal(t.thingId,o.id);
          assert.equal(t.label,o.label);
          assert.deepEqual(t.simulatorAnchor,{key:o.anchor,size:o.size});
          assert.equal(t.mask,undefined);
        }
        const p = tag.translation ?? tag.matrix.slice(12,15);
        assert.ok(Math.hypot(...p.map((v,i) => v-o.position[i])) < .001);
      }
      if (onExport) await onExport(room, glb, json);
      if (output) {
        await writeFile(join(output, room.name+'.glb'),glb);
        await writeFile(join(output, room.name+'.json'),json);
      }
    } else {
      const markers = await page.evaluate(() => {
        const scene = window.replayScene;
        return scene.getScene().getObjectByName('POIs').children.map(m => ({
          id:m.userData.poi.properties.thingId, point:m.position.clone().sub(scene.getCamera().position).toArray(),
        }));
      });
      assert.equal(markers.length,room.objects.length);
      for (const o of room.objects) {
        const p = markers.find(m=>m.id===o.id).point;
        assert.ok(Math.hypot(...p.map((v,i) => v-o.position[i])) < .001);
      }
    }
    if (output) await page.screenshot({ path:join(output,app+'-'+room.name+'.png') });
    console.log(app, room.title, room.name, ids.length,'simulator anchors');
  }
  await page.selectOption('#sim-environment',previous);
  await page.waitForFunction(name => document.body.dataset.simReady === name,previous);
  assert.match(await page.locator('#sim-credit').innerText(),/Poly Haven/);
}
