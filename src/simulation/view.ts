import * as THREE from 'three';
import { decodeGrid } from './geometry';
import { readRoom } from './room';
import { poseAt, type Environment, type Frame, type SimulationApp, type SimulationLayer, type SimulationSurface } from './studio';

const rad = Math.PI / 180;
const folder = new URL('./simulation/', document.baseURI);
const digits = (n: number) => String(n).padStart(2, '0');
const icon = (d: string) => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>';
const playIcon = icon('M7 4l12 8-12 8z');
const pauseIcon = icon('M7 4v16m10-16v16');

async function get(file: string, signal?: AbortSignal) {
  const response = await fetch(new URL(file, folder), { signal, credentials: 'omit' });
  if (!response.ok) throw new Error('Missing simulation asset');
  return response;
}

// A small full sphere behind the cut mesh supplies source colour only at gaps.
// It never participates in raycasting, depth view or exports.
function skyGeometry() {
  const geometry = new THREE.PlaneGeometry(1, 1, 128, 64);
  const { position, uv } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    const a = (uv.getX(i) - .5) * 2 * Math.PI;
    const b = (uv.getY(i) - .5) * Math.PI;
    const r = 70 * Math.cos(b);
    position.setXYZ(i, r * Math.sin(a), 70 * Math.sin(b), -r * Math.cos(a));
  }
  return geometry;
}

function createSurface(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', { antialias: true });
  const camera = new THREE.PerspectiveCamera(65, 1, .025, 100);
  const renderer = context ? new THREE.WebGLRenderer({ canvas, context }) : undefined;
  renderer?.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  const scene = new THREE.Scene();
  const photo = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const depth = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: `
      varying float range;
      void main() {
        range = length(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying float range;
      void main() {
        float d = clamp(log2(max(.1, range)) / 4. + .25, 0., 1.);
        vec3 color = mix(vec3(1.,.71,.30), vec3(.22,.68,.62), smoothstep(.05,.62,d));
        gl_FragColor = vec4(mix(color, vec3(.045,.12,.23), smoothstep(.52,1.,d)), 1.);
      }`,
  });
  const wire = new THREE.MeshBasicMaterial({wireframe: true});
  const sky = new THREE.Mesh(skyGeometry(), photo);
  const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(new THREE.BufferGeometry(), photo);
  scene.add(sky, mesh);
  let width = 0, height = 0, panorama = true;
  return {
    camera,
    available: Boolean(renderer),
    use(geometry: SimulationSurface, image: HTMLImageElement, wrap: boolean) {
      panorama = wrap;
      mesh.geometry.dispose();
      mesh.geometry = new THREE.BufferGeometry();
      mesh.geometry.setAttribute('position', new THREE.BufferAttribute(geometry.positions, 3));
      mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(geometry.uv, 2));
      mesh.geometry.setIndex(new THREE.BufferAttribute(geometry.indices, 1));
      // WebGL texture storage is immutable after the first upload. The
      // panorama, anchor palette and apartment atlas have different sizes.
      if (photo.map?.image === image) return;
      photo.map?.dispose();
      photo.map = new THREE.Texture(image);
      photo.map.colorSpace = THREE.SRGBColorSpace;
      photo.map.needsUpdate = true;
    },
    draw(frame: Frame, mode: string) {
      if (width !== frame.width || height !== frame.height) {
        width = frame.width;
        height = frame.height;
        camera.fov = frame.fov;
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer?.setSize(width, height, false);
      }
      camera.position.copy(frame.position);
      camera.quaternion.copy(frame.rotation);
      camera.updateMatrixWorld();
      sky.position.copy(camera.position);
      sky.visible = panorama && mode === 'Scene';
      mesh.material = mode === 'Depth' ? depth : mode === 'Mesh' ? wire : photo;
      renderer?.render(scene, camera);
    },
  };
}

function element<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById('sim-' + id) as T;
}

export async function mountStudio(app: SimulationApp) {
  document.title = 'Simulation · Companion ' + app.app;
  document.body.className = 'page-simulation';
  const root = document.createElement('main');
  root.id = 'sim-root';
  root.innerHTML = `
    <header>
      <div class="sim-brand">${icon('M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z M17 7l-3 7-7 3 3-7Z')}<strong>Companion ${app.app}</strong><span>Simulation</span></div>
      <a href="./" id="sim-exit" aria-label="Exit simulation">Exit ${icon('M5 12h14m-6-6 6 6-6 6')}</a>
    </header>
    <section id="sim-stage" aria-label="Virtual camera">
      <canvas id="sim-camera" aria-label="Drag or use arrow keys to look around" tabindex="0"></canvas>
      <canvas id="sim-overlay" aria-hidden="true"></canvas>
      <div id="sim-pins"></div>
      <div id="sim-modes" role="group" aria-label="Surface display">
        <button type="button" aria-pressed="true">Scene</button><button type="button" aria-pressed="false">Depth</button><button type="button" aria-pressed="false">Mesh</button>
      </div>
      <span id="sim-heading"></span>
      <div id="sim-controls">
        <button type="button" id="sim-play" aria-label="Play walk">${playIcon}</button>
        <input type="range" id="sim-progress" min="0" max="1200" value="0" aria-label="Walk position">
        <output id="sim-offset" for="sim-progress" aria-live="off"></output>
        <button type="button" id="sim-reset" aria-label="Reset view">${icon('M4 9a8.5 8.5 0 1 1 .7 7 M4 3v6h6')}</button>
      </div>
      <div id="sim-status" role="status">Opening simulation…</div>
    </section>
    <aside>
      <div id="sim-caption"><label for="sim-environment">Environment</label><span id="sim-count"></span></div>
      <select id="sim-environment" disabled></select>
      <div id="sim-actions"></div>
      <div id="sim-inventory"></div>
      <details id="sim-details"><summary>Object IDs and position</summary><dl></dl></details>
      <button type="button" id="sim-open">${icon('M3 19V6h6l2 3h10v10z M12 11v6m-3-3h6')} Open simulator room</button>
      <input id="sim-file" type="file" accept=".json" hidden>
      <span id="sim-import-error" role="alert"></span>
      <p id="sim-note">Drag to look around. Select an object to face it. Distances use estimated depth and an assumed 1.55 m camera height.</p>
    </aside>
    <footer><span id="sim-credit">Poly Haven · 360°</span><span>Simulated GPS · No recording</span></footer>`;
  // Keep /scanner.html and reverse-proxy paths when returning to normal startup.
  document.body.replaceChildren(root);
  element<HTMLAnchorElement>('exit').href = location.pathname;

  const canvas = element<HTMLCanvasElement>('camera');
  const stage = element('stage');
  const panel = element('inventory');
  const pins = element('pins');
  const modeButtons = [...element('modes').querySelectorAll('button')];
  const play = element<HTMLButtonElement>('play');
  const select = element<HTMLSelectElement>('environment');
  const slider = element<HTMLInputElement>('progress');
  const status = element('status');
  const actions = element('actions');
  const localFile = element<HTMLInputElement>('file');
  const note = element('note').textContent;
  let local: Awaited<ReturnType<typeof readRoom>> | undefined;
  let generation = 0;
  const surface = createSurface(canvas);
  let layer: SimulationLayer | undefined;
  let current: Environment | undefined;
  let request: AbortController | undefined;
  let mode = 'Scene', selected = 0, t = 0, pan = 0, pitch = 0, last = 0, animation = 0;
  const offset = new THREE.Quaternion();
  const rotation = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const labels: {button: HTMLButtonElement; pin: HTMLButtonElement; distance: HTMLSpanElement}[] = [];

  function draw() {
    if (!current || !layer) return;
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!width || !height) return;
    const pose = poseAt(current, t);
    offset.setFromEuler(new THREE.Euler(pitch, -pan, 0, 'YXZ'));
    rotation.copy(pose.rotation).multiply(offset);
    const heading = (Math.round(current.yaw - 12 * Math.sin(2 * Math.PI * t) + pan / rad) % 360 + 360) % 360;
    const frame: Frame = {
      ...pose, width, height, t,
      fov: width <= height ? 65 : Math.min(80, Math.atan(1.075 * height / width) * 2 / rad),
      rotation: {x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w},
    };
    surface.draw(frame, mode);
    layer.render?.(frame);
    element('heading').textContent = String(heading).padStart(3, '0') + '° ' +
      ['N','NE','E','SE','S','SW','W','NW'][Math.round(heading / 45) % 8];
    slider.value = String(Math.round(t * 1200));
    element('offset').textContent = Math.round(surface.camera.position.length() * 100) + ' cm';
    const taken: number[][] = [];
    for (let j = 0; j < labels.length; j++) {
      const i = (j + selected) % labels.length;
      const { button, pin, distance } = labels[i];
      position.fromArray(layer.objects[i].position);
      const range = position.distanceTo(surface.camera.position);
      distance.textContent = '≈ ' + range.toFixed(1) + ' m';
      position.project(surface.camera);
      const x = Math.round((position.x + 1) * width / 2);
      const y = Math.round((1 - position.y) * height / 2);
      const visible = position.z < 1 && position.z > -1 && x >= 0 && x < width && y >= 0 && y < height;
      button.setAttribute('aria-pressed', String(i === selected));
      pin.hidden = !visible || Boolean(layer.render);
      if (pin.hidden) continue;
      pin.setAttribute('aria-pressed', String(i === selected));
      pin.style.setProperty('--x', x + 'px');
      pin.style.setProperty('--y', y + 'px');
      const name = pin.querySelector('span')!;
      name.hidden = false;
      const w = name.offsetWidth;
      const left = Math.max(5, Math.min(width - 5 - w, x - w / 2));
      const top = [-49, 18, -85, 54, -121, 90].map(dy => y + dy).find(v =>
        v > 62 && v < height - 100 && !taken.some(([u,b,r]) => left < r+3 && left+w > u-3 && v < b+33 && v+33 > b));
      if (top === undefined) { name.hidden = true; continue; }
      taken.push([left, top, left + w]);
      name.style.setProperty('--dx', Math.round(left - x) + 'px');
      name.style.setProperty('--dy', top - y + 'px');
    }
  }

  function animate(now: number) {
    if (last) t = (t + Math.min(125, now - last) / 6000) % 1;
    last = now;
    draw();
    animation = requestAnimationFrame(animate);
  }

  function playing(value: boolean) {
    cancelAnimationFrame(animation);
    last = 0;
    animation = value ? requestAnimationFrame(animate) : 0;
    play.innerHTML = value ? pauseIcon : playIcon;
    play.setAttribute('aria-label', value ? 'Pause walk' : 'Play walk');
  }

  function resetView() {
    playing(false);
    t = pan = pitch = 0;
    if (!current?.room || !layer?.objects.length) return;
    // Frame low furniture above the transport. Some small Quest rooms
    // place both tagged planes behind the starting camera.
    if (current.room === 'pico') pitch = -.24;
    if (layer.objects.every(o => o.position[2] >= 0) && current.yaw === 0) {
      const [x, y, z] = layer.objects[0].position;
      pan = Math.atan2(x, -z);
      pitch = Math.atan2(y, Math.hypot(x, z));
    }
  }

  function focus(index: number, face: boolean) {
    if (!current || !layer) return;
    selected = index;
    const obj = layer.objects[index];
    if (face) {
      playing(false);
      const direction = position.fromArray(obj.position).sub(surface.camera.position);
      pan = Math.atan2(direction.x, -direction.z) - (current.yaw - 12 * Math.sin(2 * Math.PI * t)) * rad;
      pitch = Math.atan2(direction.y, Math.hypot(direction.x, direction.z));
    }
    const list = element('details').querySelector('dl')!;
    list.replaceChildren();
    for (const [key, value] of [
      ['Scan', obj.objectId], ['Compass', obj.id], ['XYZ in metres', obj.position.map(v => v.toFixed(3)).join(' / ')],
      'anchor' in obj ? ['Scene anchor', obj.anchor] : ['Detection', obj.label + ' · ' + Math.round(obj.confidence * 100) + '%'],
      ['Placement', 'anchor' in obj ? (obj.placement === 'scene-plane' ? 'Simulator plane' : 'Simulator bounds')
        : obj.placement === 'depth' ? 'Offline depth ray beyond 5 m' : 'Simulated hit test'],
    ]) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = key; dd.textContent = value; list.append(dt, dd);
    }
    draw();
  }

  function renderInventory(objects: SimulationLayer['objects']) {
    objects.forEach((object, i) => {
      const button = document.createElement('button'), pin = document.createElement('button');
      const number = document.createElement('span'), title = document.createElement('span');
      const distance = document.createElement('span'), mark = document.createElement('span');
      number.textContent = digits(i + 1);
      title.textContent = object.label;
      button.dataset.simThing = object.id;
      button.append(number, title, distance);
      pin.setAttribute('aria-label', 'Inspect ' + object.label);
      mark.textContent = object.label;
      pin.append(mark);
      button.onclick = () => focus(i, true);
      pin.onclick = () => focus(i, false);
      panel.append(button);
      pins.append(pin);
      labels.push({ button, pin, distance });
    });
  }

  function failure(message: string) {
    status.hidden = false;
    status.textContent = message;
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.onclick = () => location.reload();
    status.append(retry);
  }

  async function load(env: Environment) {
    generation++;
    element('import-error').textContent = '';
    request?.abort();
    const { signal } = request = new AbortController();
    delete document.body.dataset.simReady;
    playing(false);
    select.value = env.name;
    const url = new URL(location.href);
    if (env.room) url.searchParams.delete('scene');
    else url.searchParams.set('scene', env.name);
    history.replaceState(null, '', url);
    status.hidden = false;
    status.textContent = 'Opening ' + env.title + '…';
    layer?.dispose();
    layer = current = undefined;
    labels.length = 0;
    panel.replaceChildren(); pins.replaceChildren(); actions.replaceChildren();
    element('details').hidden = true;
    element('count').textContent = '';
    const nextActions = document.createElement('div');
    const overlay = document.createElement('canvas');
    overlay.id = 'sim-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    element('overlay').replaceWith(overlay);
    try {
      let grid: ReturnType<typeof decodeGrid>, image: HTMLImageElement;
      if (env.room) {
        if (!local || env !== local.room) throw new Error('Missing local room');
        ({ grid, image } = local);
      } else {
        image = new Image();
        image.src = new URL(env.name + '.webp', folder).href;
        const [bytes] = await Promise.all([
          get(env.name + '.bin', signal).then(response => response.arrayBuffer()), image.decode(),
        ]);
        if (signal.aborted) return;
        grid = decodeGrid(bytes);
      }
      let preview: SimulationSurface | undefined;
      // The panorama backdrop would conceal exactly the gaps the mesh switch compares.
      const previewSurface = (geometry: SimulationSurface) => {
        if (signal.aborted) return;
        preview = geometry;
        if (current === env) {
          surface.use(geometry, image, false);
          draw();
        }
      };
      const next = await app.mount({
        env, overlay, positions: grid.positions, indices: grid.indices,
        texture: { image, uv: grid.uv }, actions: nextActions, previewSurface,
      });
      if (signal.aborted) { next.dispose(); return; }
      layer = next;
      if (next.objects.length !== env.objects.length || (!env.room && !next.objects.length)) throw new Error('Unexpected object count');
      surface.use(preview ?? grid, image, !env.room && !preview);
      element('credit').textContent = env.room === 'quest' ? 'Quest · Anchor layout' :
        env.room === 'pico' ? 'PICO · Camera model' : 'Poly Haven · 360°';
      element('note').textContent = env.room
        ? 'Local room · Simulator coordinates. Objects use scene labels and geometry. No vision model ran.'
        : note;
      actions.replaceChildren(...Array.from(nextActions.childNodes));
      current = env;
      resetView();
      element('count').textContent = next.objects.length + (next.objects.length === 1 ? ' object' : ' objects');
      element('details').hidden = !next.objects.length;
      if (!next.objects.length) element('details').querySelector('dl')!.replaceChildren();
      renderInventory(next.objects);
      if (!surface.available) {
        modeButtons.forEach(button => button.disabled = true);
        failure('WebGL 2 is unavailable. The object list is still available.');
      } else status.hidden = true;
      if (next.objects.length) focus(0, false);
      else draw();
      document.body.dataset.simReady = env.name;
    } catch (error) {
      if (!signal.aborted) {
        console.error('Simulation scene failed', error);
        failure('Could not open this scene. Select another environment or reload.');
      }
    }
  }

  modeButtons.forEach(button => {
    button.onclick = () => {
      mode = button.textContent || 'Scene';
      modeButtons.forEach(b => b.setAttribute('aria-pressed', String(b === button)));
      draw();
    };
  });
  play.onclick = () => playing(!animation);
  slider.oninput = () => { playing(false); t = Number(slider.value) / 1200; draw(); };
  element('reset').onclick = () => { resetView(); draw(); };
  let drag: [number, number, number, number] | undefined;
  canvas.onpointerdown = e => {
    canvas.setPointerCapture(e.pointerId);
    drag = [e.clientX,e.clientY,pan,pitch];
  };
  canvas.onlostpointercapture = () => { drag = undefined; };
  const limit = (value: number) => Math.max(-1.48, Math.min(1.48, value));
  canvas.onpointermove = e => {
    if (!drag) return;
    const speed = surface.camera.fov * rad / stage.clientHeight;
    pan = drag[2] - (e.clientX - drag[0]) * speed;
    pitch = limit(drag[3] + (e.clientY - drag[1]) * speed);
    draw();
  };
  canvas.onkeydown = e => {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    pan += e.key === 'ArrowRight' ? .1 : e.key === 'ArrowLeft' ? -.1 : 0;
    pitch = limit(pitch + (e.key === 'ArrowUp' ? .1 : e.key === 'ArrowDown' ? -.1 : 0));
    draw();
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) playing(false); });
  new ResizeObserver(() => requestAnimationFrame(draw)).observe(stage);
  try {
    const catalog: Environment[] = await (await get('environments.json')).json();
    if (!catalog.length || catalog.some(e => !/^[a-z0-9_]+$/.test(e.name))) throw new Error('Invalid catalog');
    catalog.forEach(env => select.add(new Option(env.title, env.name)));
    select.disabled = false;
    select.onchange = () => void load(catalog[select.selectedIndex] ?? local!.room);
    element('open').onclick = () => localFile.click();
    localFile.onchange = async () => {
      const file = localFile.files?.[0];
      localFile.value = '';
      if (!file) return;
      const id = ++generation;
      playing(false);
      try {
        const result = await readRoom(file);
        if (id !== generation) return;
        if (local) select.remove(catalog.length);
        local = result;
        select.add(new Option(local.room.title, local.room.name));
        await load(local.room);
      } catch {
        if (id === generation) element('import-error').textContent = 'Choose a valid .room.json prepared by Scan.';
      }
    };
    const scene = new URL(location.href).searchParams.get('scene');
    await load(catalog.find(env => env.name === scene) || catalog[0]);
  } catch {
    failure('Unable to load the environment list.');
  }
}
