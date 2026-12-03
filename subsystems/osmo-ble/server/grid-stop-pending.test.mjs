import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { OsmoBleTransport } from './ble-transport.mjs';
import { decodeFrame } from '../protocol/duml.mjs';
import { CMD_SET, CMD_ID } from '../protocol/constants.mjs';

// POST /api/grid-stop at the two moments a run has neither a gate to release nor a position in flight: while the park
// between stations is still writing its first stop (before the station gate is set), and while the phone's MCP session
// is opening (before the first position). The backend answers both "Scan will stop after the current position", so the
// run has to end there: no park, no move, no photo. Through the real request handler of server/backend.mjs; nothing
// listens (BACKEND_NO_LISTEN). The transport is the real one, with the link reported as up and its write
// characteristic replaced by a stub that can hold one write. The phone's MCP endpoint is a stubbed fetch, so there is
// no network.
process.env.BACKEND_NO_LISTEN = '1';
for (const name of Object.keys(process.env)) {
  if (name.startsWith('ANDROID_MCP_')) delete process.env[name];
}
process.env.ANDROID_MCP_ENV_FILE = ''; // never read the repo's .env from a test
process.env.ANDROID_MCP_CONFIG = '/nonexistent/grid-stop-no-device-registry.json';

Object.defineProperty(OsmoBleTransport.prototype, 'connected', { get: () => true, configurable: true });
Object.defineProperty(OsmoBleTransport.prototype, 'linked', { get: () => true, configurable: true });

const backend = await import('./backend.mjs');
const { server, setScanStateForTest, transportForTest } = backend;
const transport = transportForTest();

/** Every frame written, in order. With `link.holdNext` set, the next write is held until `link.release()`. */
const sent = [];
const link = { holdNext: false, release: null, onHeld: null };
const characteristic = {
  writeAsync: async (bytes) => {
    sent.push(Uint8Array.from(bytes));
    if (link.holdNext) {
      link.holdNext = false;
      await new Promise((resolve) => {
        link.release = resolve;
        link.onHeld?.();
      });
    }
  },
};

// The phone's MCP endpoint, stubbed. It counts photos, and `initialize` can be held to keep a run inside client.open().
const PHONE = 'http://fake-phone.test:8080/mcp';
const TOKEN = 'grid-stop-test-token';
const phone = { photos: 0, hold: null, onInitialize: null };
const jsonResponse = (body, headers = {}) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'content-type': 'application/json', ...headers },
});
globalThis.fetch = async (url, init = {}) => {
  if (url !== PHONE) throw new Error(`grid-stop test made a network call to ${url}`);
  if (init.method === 'DELETE') return new Response('', { status: 200 });
  const msg = JSON.parse(init.body);
  if (msg.method === 'initialize') {
    phone.onInitialize?.();
    if (phone.hold) await phone.hold;
    return jsonResponse(
      { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake-phone' } } },
      { 'mcp-session-id': 'grid-stop-session' },
    );
  }
  if (msg.method === 'notifications/initialized') return new Response('', { status: 202 });
  if (msg.method === 'tools/call') {
    if (msg.params.name === 'android_save_camera_photo') phone.photos += 1;
    const text = msg.params.name === 'android_share_file_via_web' ? 'http://fake-phone.test:8080/s/grid-stop.jpg' : 'ok';
    return jsonResponse({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } });
  }
  throw new Error(`grid-stop test saw an unexpected MCP call: ${msg.method}`);
};

/**
 * One request through the real handler. A streamed (NDJSON) response comes back as an array of events, each also
 * handed to `onEvent` as it is written; anything else comes back as parsed JSON.
 */
function call(method, path, body, onEvent = () => {}) {
  return new Promise((resolve) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.url = path;
    req.headers = { host: 'localhost:8788' };
    const chunks = [];
    let contentType = 'application/json';
    const res = {
      headersSent: false,
      writeHead(code, headers = {}) {
        this.statusCode = code;
        this.headersSent = true;
        contentType = headers['Content-Type'] ?? contentType;
      },
      write(chunk) {
        chunks.push(String(chunk));
        if (contentType === 'application/x-ndjson') {
          for (const line of String(chunk).split('\n').filter(Boolean)) onEvent(JSON.parse(line));
        }
      },
      end(chunk) {
        if (chunk) chunks.push(String(chunk));
        const text = chunks.join('');
        const parsed = contentType === 'application/x-ndjson'
          ? text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
          : JSON.parse(text || 'null');
        resolve({ status: this.statusCode, body: parsed });
      },
    };
    server.emit('request', req, res);
  });
}

/** A speed command, by its decoded bytes: `zero` on every axis is a stop, anything else drives the motors. */
function isSpeedFrame(bytes, { zero }) {
  const f = decodeFrame(bytes);
  return f.cmdSet === CMD_SET.GIMBAL_FN && f.cmdId === CMD_ID.GIMBAL_SPEED_CTRL && f.payload.slice(0, 6).every((b) => b === 0) === zero;
}
const isDriveFrame = (bytes) => isSpeedFrame(bytes, { zero: false });
const isStopFrame = (bytes) => isSpeedFrame(bytes, { zero: true });

/** A tick that lets the request in flight run first, as a second client's request would arrive. */
const later = (fn) => new Promise((resolve) => setImmediate(resolve)).then(fn);

// A pose the closed loop can act on: quaternion [x, y, z, w] for pan 0, tilt 0.
const LEVEL = [0, 0, 0, 1];
// Two stations of one position each, no photos, short moves. The park waits at most 5 s, so a run that parks when it
// should not cannot hold the test past its own timeout.
const TWO_STATIONS = { pans: [120], tilts: [0], stations: 2, capturePhotos: false, probeArc: false, maxMs: 300, dwellMs: 1, stationWaitMaxMs: 5000 };
const SWEEP_NOTE = 'Scan will stop after the current position.';

beforeEach(() => {
  sent.length = 0;
  link.holdNext = false;
  link.release = null;
  link.onHeld = null;
  phone.photos = 0;
  phone.hold = null;
  phone.onInitialize = null;
  setScanStateForTest({ scanRunning: false });
  transport.lastQuaternion = LEVEL;
  transport._writeChar = null;
  transport._writeCandidates = [{ characteristic, withResponse: false, uuid: 'fff5' }];
});

/**
 * A two-station run and one grid-stop. With `stopDuringTheParkWrite`, the stop is sent while the park's first stop
 * write is held, the write is released once the stop has been answered, and a park prompt, if one still appears, is
 * answered with Continue at once, as the Gimbal page's button, a CLI run with --yes or a curl would. Without it, the
 * stop is sent once the run is parked, and nothing advances. `afterTheStop` is what was written after the stop was
 * answered, in the first case.
 */
async function twoStationRun({ stopDuringTheParkWrite }) {
  const phases = [];
  let stop = null;
  let advance = null;
  let answeredAt = null;
  const held = new Promise((resolve) => { link.onHeld = resolve; });
  const run = call('POST', '/api/grid-capture', TWO_STATIONS, (event) => {
    phases.push(event.phase);
    // The run's next write after this event is awaitStation's stop.
    if (stopDuringTheParkWrite && event.phase === 'station-done' && event.station === 1) link.holdNext = true;
    if (event.phase === 'awaiting-station') {
      if (stopDuringTheParkWrite) advance ??= later(() => call('POST', '/api/grid-advance'));
      else stop ??= later(() => call('POST', '/api/grid-stop'));
    }
  });
  if (stopDuringTheParkWrite) {
    await held;
    stop = await call('POST', '/api/grid-stop');
    answeredAt = sent.length;
    link.release();
  }
  const { status, body: events } = await run;
  assert.equal(status, 200);
  return {
    phases,
    stop: await stop,
    advance: await advance,
    afterTheStop: answeredAt === null ? [] : sent.slice(answeredAt),
    done: events.at(-1),
  };
}

test('a stop that lands while the park writes its first stop ends the run there: no park and no further motion', { timeout: 20000 }, async () => {
  const { phases, stop, advance, afterTheStop, done } = await twoStationRun({ stopDuringTheParkWrite: true });
  assert.equal(stop.status, 200);
  assert.equal(stop.body.stopped, true);
  assert.equal(stop.body.note, SWEEP_NOTE);
  assert.ok(!phases.includes('awaiting-station'), `the run must not park after an acknowledged stop: ${phases.join(' ')}`);
  assert.equal(advance, null, 'there was no park prompt to answer');
  assert.equal(afterTheStop.filter(isDriveFrame).length, 0, 'no speed is written after the stop was acknowledged');
  assert.ok(afterTheStop.length > 0 && afterTheStop.every(isStopFrame), 'the run ends on a stop, and writes nothing else');
  assert.equal(done.phase, 'done');
  assert.equal(done.incompleteReason, 'Stopped by request after 1 of 2 station(s).');
  assert.equal(done.stations.length, 1);
});

test('a stop that lands while the park writes its first stop ends the run with the summary a stop sent while parked gives', { timeout: 20000 }, async () => {
  const parked = await twoStationRun({ stopDuringTheParkWrite: false });
  assert.ok(parked.phases.includes('awaiting-station'), `the control run parks: ${parked.phases.join(' ')}`);
  assert.equal(parked.stop.body.stopped, true);
  assert.match(parked.stop.body.note, /^Stopping with 1 of 2 station\(s\) captured\./);
  const atTheSeam = await twoStationRun({ stopDuringTheParkWrite: true });
  assert.deepEqual(atTheSeam.done, parked.done);
});

test('a stop that lands while the phone session opens drives no position and takes no photo', { timeout: 20000 }, async () => {
  let release;
  phone.hold = new Promise((resolve) => { release = resolve; });
  const opening = new Promise((resolve) => { phone.onInitialize = resolve; });
  const phases = [];
  const run = call('POST', '/api/grid-capture', {
    ...TWO_STATIONS, stations: 1, capturePhotos: true, deviceUrl: PHONE, deviceToken: TOKEN,
  }, (event) => phases.push(event.phase));
  await opening;
  const stop = await call('POST', '/api/grid-stop');
  release();
  const { status, body: events } = await run;
  assert.equal(status, 200);
  assert.equal(stop.body.stopped, true);
  assert.equal(stop.body.note, SWEEP_NOTE);
  assert.ok(!phases.includes('moving'), `no position is started after the stop: ${phases.join(' ')}`);
  assert.equal(sent.filter(isDriveFrame).length, 0, 'no speed is written after the stop was acknowledged');
  assert.equal(phone.photos, 0, 'no photo is taken after the stop was acknowledged');
  assert.equal(events.at(-1).incompleteReason, 'Stopped by request during station 1 of 1, after 0 of 1 position(s) in it.');
});
