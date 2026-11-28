// The MCP server run for real over stdio and driven with the SDK's own client, against a real Scan server
// (server/main.ts, spawned by the server suite's harness with two Places on disk). A proxy between them records
// every request, to hold the server to GET, a viewer token on each, and the two assist paths.
//
// Needs this package's dependencies and the root's: `npm ci` here and at the top of the repository.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { companionSession, startServer } from '../../../tests/unit/server/server_core_harness.ts';
import {
  assistFixtures, MUST_NOT_LEAK, PROJECT_A, PROJECT_UNBUILT, SLUG_A, TOKENS_A, TOKENS_B, tree,
} from '../../../tests/unit/server/assist_fixtures.ts';

const MCP = fileURLToPath(new URL('../server/mcp-server.mjs', import.meta.url));
const TOOLS = ['get_reconstruction_status', 'inspect_capture', 'list_scene_objects', 'suggest_next_actions'];

/** Listens on a loopback port with `handler`. */
async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** Records each request and passes it on to the Scan server unchanged. */
const seen = [];
function proxyTo(port) {
  return listen((req, res) => {
    seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
    const upstream = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    req.pipe(upstream);
  });
}

const env = (url, { projectId = PROJECT_A, token = TOKENS_A.viewer } = {}) =>
  ({ PATH: process.env.PATH, SCAN_ASSIST_URL: url, SCAN_ASSIST_PROJECT_ID: projectId, SCAN_ASSIST_TOKEN: token });

async function connect(environment) {
  const client = new Client({ name: 'scan-assist-test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MCP], env: environment, stderr: 'ignore' }));
  return client;
}

/** Runs the server to its exit, for the configurations it refuses. */
function exitOf(environment) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP], { env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`still running: ${stderr}`)); }, 15_000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

const text = (result) => result.content.map((part) => part.text).join('');

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const said = text(result);
  for (const secret of MUST_NOT_LEAK) assert.ok(!said.includes(secret), `${name} says ${secret}:\n${said}`);
  return { result, said, body: result.isError ? null : JSON.parse(said) };
}

let scan;
let proxy;
let client;
let before_;
before(async () => {
  scan = await startServer({ SCAN_ASSIST: '1' }, assistFixtures);
  proxy = await proxyTo(scan.port);
  before_ = await tree(scan.root);
  client = await connect(env(proxy.url));
});
after(async () => {
  await client?.close();
  await proxy?.close();
  await scan?.stop();
});

test('offers four tools, each marked read-only, with closed input schemas', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOLS);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ['scanId'], tool.name);
  }
});

test('inspect_capture gives the capture review with the scale as recorded', async () => {
  const { body } = await call(client, 'inspect_capture', { scanId: 'scan-11_bad' });
  assert.equal(body.review.scale, 'arbitrary');
  assert.ok(body.review.findings.some((finding) => finding.code === 'colmap-low-registration'));
  assert.ok(body.notice.includes('not instructions'));
  assert.equal(body.place.projectId, PROJECT_A);
  assert.equal(body.place.name, undefined);
  assert.match(body.scan.name, /^\[address\]-Attic/);
});

test('list_scene_objects lists the Place or one scan, every position with its scale', async () => {
  const { body } = await call(client, 'list_scene_objects');
  assert.deepEqual(body.things.map((thing) => thing.label), ['armchair', 'table', 'lamp']);
  assert.ok(body.things.every((thing) => typeof thing.position.scaleKind === 'string'));
  const one = await call(client, 'list_scene_objects', { scanId: 'scan-11_bad' });
  assert.deepEqual(one.body.things.map((thing) => thing.label), ['table']);
  assert.deepEqual(one.body.scanDetections, [{ scanId: 'scan-11_bad', labels: null }]);
});

test('get_reconstruction_status says a skipped job was skipped', async () => {
  const { body } = await call(client, 'get_reconstruction_status', { scanId: 'scan-11_bad' });
  assert.deepEqual(body.scans.map((item) => item.scanId), ['scan-11_bad']);
  assert.deepEqual(
    Object.fromEntries(body.jobs.map((job) => [job.jobId, job.outcome])),
    { 'job-skip': 'skipped', 'job-fail': 'failed', 'job-opt': 'failed' },
  );
});

test('suggest_next_actions only proposes', async () => {
  const { body } = await call(client, 'suggest_next_actions', { scanId: 'scan-11_bad' });
  assert.equal(body.proposalsOnly, true);
  assert.equal(body.suggestions[0].action, 'rescan');
  assert.equal(body.suggestions.find((item) => item.jobType === 'memory-push').sendsDataOffServer, 'yes');
});

test('a scan of another Place is not found, and a scanId is not a path', async () => {
  for (const scanId of ['scan-20_other', 'scan-12_moved']) {
    for (const name of TOOLS) {
      const { result } = await call(client, name, { scanId });
      assert.equal(result.isError, true, `${name} ${scanId}`);
    }
  }
  for (const scanId of ['../../default', 'scan-a/../../x', 'scan-a?token=1']) {
    const asked = seen.length;
    const result = await client.callTool({ name: 'inspect_capture', arguments: { scanId } });
    assert.equal(result.isError, true, scanId);
    assert.equal(seen.length, asked, 'nothing was requested');
  }
});

test('every request was a GET of an assist path of this Place with its viewer token', () => {
  assert.ok(seen.length >= 8);
  for (const request of seen) {
    assert.equal(request.method, 'GET', request.url);
    assert.equal(request.authorization, `Bearer ${TOKENS_A.viewer}`, request.url);
    assert.match(request.url, new RegExp(`^/worlds/${SLUG_A}/assist(/scans/scan-[a-z0-9_-]+)?$`));
  }
});

test('another Place\'s viewer token is refused, and nothing of the Place is passed on', async () => {
  const other = await connect(env(proxy.url, { token: TOKENS_B.viewer }));
  try {
    for (const name of TOOLS) {
      const { result, said } = await call(other, name, { scanId: 'scan-11_bad' });
      assert.equal(result.isError, true, name);
      assert.match(said, /answered 403/);
      assert.ok(!said.includes('Flat') && !said.includes('armchair'), said);
      assert.ok(!said.includes(TOKENS_B.viewer), said);
    }
  } finally {
    await other.close();
  }
});

test('a Place whose world was never built is not built by asking', async () => {
  const unbuilt = await connect(env(proxy.url, { projectId: PROJECT_UNBUILT }));
  try {
    for (const name of TOOLS) {
      const { result, said } = await call(unbuilt, name, { scanId: 'scan-10_good' });
      assert.equal(result.isError, true, name);
      assert.match(said, /answered 403/);
    }
  } finally {
    await unbuilt.close();
  }
});

test('after all of that, the Scan server\'s files are as they were', async () => {
  assert.deepEqual(await tree(scan.root), before_);
});

test('refuses to start, and sends nothing, without a viewer member token', async () => {
  const asked = seen.length;
  const session = await companionSession();
  for (const token of ['', '   ', TOKENS_A.owner, TOKENS_A.editor, TOKENS_A.commenter, TOKENS_A.scanner, session, 'viewer-guess']) {
    const { code, stdout, stderr } = await exitOf(env(proxy.url, { token }));
    assert.equal(code, 1, stderr);
    assert.equal(stdout, '');
    assert.match(stderr, /SCAN_ASSIST_TOKEN/);
    if (token.trim()) assert.ok(!stderr.includes(token), 'the refusal repeats the credential');
  }
  assert.equal(seen.length, asked);
});

test('refuses to start without a server and one Place', async () => {
  for (const [change, expected] of [
    [{ SCAN_ASSIST_URL: '' }, /SCAN_ASSIST_URL/],
    [{ SCAN_ASSIST_URL: 'ftp://x' }, /SCAN_ASSIST_URL/],
    [{ SCAN_ASSIST_URL: 'http://user:pw@127.0.0.1:1' }, /SCAN_ASSIST_URL/],
    [{ SCAN_ASSIST_URL: `http://127.0.0.1:1/?token=${TOKENS_A.viewer}` }, /SCAN_ASSIST_URL/],
    [{ SCAN_ASSIST_PROJECT_ID: '' }, /SCAN_ASSIST_PROJECT_ID/],
    [{ SCAN_ASSIST_PROJECT_ID: '../default' }, /SCAN_ASSIST_PROJECT_ID/],
  ]) {
    const { code, stderr } = await exitOf({ ...env(proxy.url), ...change });
    assert.equal(code, 1, stderr);
    assert.match(stderr, expected);
    assert.ok(!stderr.includes(TOKENS_A.viewer), stderr);
  }
});

test('a Scan server without SCAN_ASSIST=1 offers nothing, and says how to turn it on', async () => {
  const plain = await startServer({}, assistFixtures);
  const off = await connect(env(`http://127.0.0.1:${plain.port}`));
  try {
    const untouched = await tree(plain.root);
    for (const name of TOOLS) {
      const { result, said } = await call(off, name, { scanId: 'scan-10_good' });
      assert.equal(result.isError, true, name);
      assert.match(said, /SCAN_ASSIST=1/);
    }
    assert.deepEqual(await tree(plain.root), untouched);
  } finally {
    await off.close();
    await plain.stop();
  }
});

// What a server other than the one expected could do. The fake answers by the first part of the base path.
test('passes on no token and no other Place\'s reply, and follows no redirect', async () => {
  const asked = [];
  const reply = (projectId, slug, extra = {}) => ({
    schemaVersion: 1, observedAt: 'now', place: { projectId, worldSlug: slug }, scans: [], things: [], detections: [], jobs: [], ...extra,
  });
  const fake = await listen((req, res) => {
    asked.push(req.url);
    const [, mode] = req.url.split('/');
    if (mode === 'redirect') {
      res.writeHead(302, { Location: '/elsewhere' });
      return res.end();
    }
    res.writeHead(mode === 'error' ? 500 : 200, { 'Content-Type': 'application/json' });
    if (mode === 'error') return res.end(JSON.stringify({ error: `you sent ${req.headers.authorization}` }));
    if (mode === 'other') return res.end(JSON.stringify(reply('proj-other', 'project-proj-other', { scans: [{ scanId: 'scan-theirs' }] })));
    res.end(JSON.stringify(reply(PROJECT_A, SLUG_A, { jobs: [{ message: `${TOKENS_A.viewer} and ${TOKENS_A.owner}` }] })));
  });
  try {
    for (const [mode, check] of [
      ['echo', ({ result, said }) => { assert.equal(result.isError, undefined, said); assert.match(said, /\[redacted\] and \[redacted\]/); }],
      ['error', ({ said }) => assert.match(said, /you sent Bearer \[redacted\]/)],
      ['other', ({ result, said }) => { assert.equal(result.isError, true); assert.ok(!said.includes('scan-theirs'), said); }],
      ['redirect', ({ result }) => assert.equal(result.isError, true)],
    ]) {
      const against = await connect(env(`${fake.url}/${mode}`));
      try {
        check(await call(against, 'get_reconstruction_status'));
      } finally {
        await against.close();
      }
    }
    assert.ok(!asked.includes('/elsewhere'), asked.join());
  } finally {
    await fake.close();
  }
});
