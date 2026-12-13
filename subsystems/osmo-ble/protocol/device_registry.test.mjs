import test from 'node:test';
import assert from 'node:assert/strict';
import { envSlug, expandEnvRefs, hostLabel, parseEnvFile, parseMcpDevices, resolveDevice } from './device_registry.mjs';

// A trimmed copy of the repo's real .mcp.json shape, including the stdio entry that is not a
// phone and must not be offered as one.
const MCP_JSON = {
  mcpServers: {
    'android-tab-s8-ultra': {
      type: 'http',
      url: 'http://lab-tab-s8-ultra.example.ts.net:8080/mcp',
      headers: { Authorization: 'Bearer ${ANDROID_MCP_TOKEN_TAB_S8_ULTRA}' },
    },
    'android-beam-pro-1': {
      type: 'http',
      url: 'http://beam-pro-1.example.ts.net:8080/mcp',
      headers: { Authorization: 'Bearer ${ANDROID_MCP_TOKEN_BEAM_PRO_1}' },
    },
    'osmo-gimbal': { command: 'node', args: ['subsystems/osmo-ble/server/mcp-server.mjs'] },
  },
};
const DEVICES = parseMcpDevices(MCP_JSON);
const SECRET = 'sk-not-a-real-token-0123456789';

test('envSlug maps a device name onto its token variable suffix', () => {
  assert.equal(envSlug('beam-pro-1'), 'BEAM_PRO_1');
  assert.equal(envSlug('android-tab-s9-ultra'), 'TAB_S9_ULTRA');
});

test('hostLabel reduces a device URL to the name .mcp.json keys it by', () => {
  assert.equal(hostLabel('http://beam-pro-1.example.ts.net:8080/mcp'), 'beam-pro-1');
  assert.equal(hostLabel('not a url'), '');
});

test('parseMcpDevices reads the URL and the token VARIABLE NAME, skipping non-http entries', () => {
  assert.deepEqual(DEVICES.map((d) => d.name).sort(), ['beam-pro-1', 'tab-s8-ultra']);
  const beam = DEVICES.find((d) => d.name === 'beam-pro-1');
  assert.equal(beam.url, 'http://beam-pro-1.example.ts.net:8080/mcp');
  assert.equal(beam.tokenEnv, 'ANDROID_MCP_TOKEN_BEAM_PRO_1');
});

// The hostname is NOT a reliable source for the token variable — the real fleet has a tablet
// whose host label (here lab-tab-s8-ultra) differs from its key, behind ANDROID_MCP_TOKEN_TAB_S8_ULTRA. Deriving the variable from the
// host would look right on beam-pro-1 and be wrong on half the fleet, which is why the
// mapping is read from the file that already states it.
test('the token variable follows the .mcp.json key, not the hostname', () => {
  const tab = DEVICES.find((d) => d.name === 'tab-s8-ultra');
  assert.equal(tab.tokenEnv, 'ANDROID_MCP_TOKEN_TAB_S8_ULTRA');
  assert.equal(hostLabel(tab.url), 'lab-tab-s8-ultra');
});

test('a literal Authorization header is never read as a token', () => {
  const devices = parseMcpDevices({
    mcpServers: { 'android-x': { url: 'http://x.ts.net:8080/mcp', headers: { Authorization: `Bearer ${SECRET}` } } },
  });
  assert.equal(devices[0].tokenEnv, 'ANDROID_MCP_TOKEN_X');
  assert.ok(!JSON.stringify(devices).includes(SECRET));
});

test('parseEnvFile reads KEY=VALUE, ignoring comments, blanks and quotes', () => {
  const parsed = parseEnvFile('# comment\n\nANDROID_MCP_TOKEN_BEAM_PRO_1="abc"\nexport OTHER=1\nnot a pair\n');
  assert.equal(parsed.ANDROID_MCP_TOKEN_BEAM_PRO_1, 'abc');
  assert.equal(parsed.OTHER, '1');
  assert.equal(Object.keys(parsed).length, 2);
});

test('a device with its own token resolves with no request fields at all', () => {
  const r = resolveDevice({ request: {}, env: { ANDROID_MCP_TOKEN_BEAM_PRO_1: SECRET }, devices: DEVICES });
  assert.equal(r.ok, true);
  assert.equal(r.device, 'beam-pro-1');
  assert.equal(r.url, 'http://beam-pro-1.example.ts.net:8080/mcp');
  assert.equal(r.token, SECRET);
  assert.equal(r.tokenEnv, 'ANDROID_MCP_TOKEN_BEAM_PRO_1');
});

test('ANDROID_MCP_DEVICE picks which phone, and gets THAT phone\'s token', () => {
  const env = { ANDROID_MCP_DEVICE: 'tab-s8-ultra', ANDROID_MCP_TOKEN_TAB_S8_ULTRA: 'tab-tok', ANDROID_MCP_TOKEN_BEAM_PRO_1: 'beam-tok' };
  const r = resolveDevice({ request: {}, env, devices: DEVICES });
  assert.equal(r.ok, true);
  assert.equal(r.device, 'tab-s8-ultra');
  assert.equal(r.token, 'tab-tok');
});

test('a per-device token wins over a shared ANDROID_MCP_TOKEN', () => {
  const env = { ANDROID_MCP_TOKEN: 'shared-wrong', ANDROID_MCP_TOKEN_BEAM_PRO_1: 'beam-right' };
  const r = resolveDevice({ request: { device: 'beam-pro-1' }, env, devices: DEVICES });
  assert.equal(r.token, 'beam-right');
  assert.equal(r.tokenEnv, 'ANDROID_MCP_TOKEN_BEAM_PRO_1');
});

test('a bare ANDROID_MCP_URL still finds the per-device token by matching the host back to the registry', () => {
  const env = { ANDROID_MCP_URL: 'http://beam-pro-1.example.ts.net:8080/mcp', ANDROID_MCP_TOKEN_BEAM_PRO_1: SECRET };
  const r = resolveDevice({ request: {}, env, devices: DEVICES });
  assert.equal(r.ok, true);
  assert.equal(r.device, 'beam-pro-1');
  assert.equal(r.token, SECRET);
});

test('a single-phone setup with only ANDROID_MCP_URL/ANDROID_MCP_TOKEN keeps working', () => {
  const env = { ANDROID_MCP_URL: 'http://phone.example:8080/mcp', ANDROID_MCP_TOKEN: SECRET };
  const r = resolveDevice({ request: {}, env, devices: [] });
  assert.equal(r.ok, true);
  assert.equal(r.token, SECRET);
  assert.equal(r.tokenEnv, 'ANDROID_MCP_TOKEN');
});

test('explicit request fields still win over everything resolved', () => {
  const env = { ANDROID_MCP_TOKEN_BEAM_PRO_1: 'from-env' };
  const r = resolveDevice({ request: { deviceUrl: 'http://other:8080/mcp', deviceToken: 'from-request' }, env, devices: DEVICES });
  assert.equal(r.url, 'http://other:8080/mcp');
  assert.equal(r.token, 'from-request');
  assert.equal(r.tokenEnv, null, 'a request-supplied token came from no variable');
});

test('an explicit URL with no token of its own still resolves the token from the environment', () => {
  const env = { ANDROID_MCP_TOKEN_BEAM_PRO_1: SECRET };
  const r = resolveDevice({
    request: { deviceUrl: 'http://beam-pro-1.example.ts.net:8080/mcp' },
    env,
    devices: DEVICES,
  });
  assert.equal(r.ok, true);
  assert.equal(r.token, SECRET);
});

test('a known fleet with no token set names each device\'s token variable', () => {
  const r = resolveDevice({ request: {}, env: {}, devices: DEVICES });
  assert.equal(r.ok, false);
  assert.match(r.remediation, /ANDROID_MCP_TOKEN_BEAM_PRO_1/);
  assert.match(r.remediation, /ANDROID_MCP_TOKEN_TAB_S8_ULTRA/);
  assert.match(r.remediation, /beam-pro-1/);
});

test('an empty registry falls back to the single-phone variables, not an empty list', () => {
  const r = resolveDevice({ request: {}, env: {}, devices: [] });
  assert.equal(r.ok, false);
  assert.match(r.remediation, /ANDROID_MCP_URL/);
  assert.match(r.remediation, /ANDROID_MCP_TOKEN/);
  assert.doesNotMatch(r.remediation, /\(none/);
});

test('a known device whose token is missing names that exact variable', () => {
  const r = resolveDevice({ request: { device: 'beam-pro-1' }, env: {}, devices: DEVICES });
  assert.equal(r.ok, false);
  assert.match(r.remediation, /ANDROID_MCP_TOKEN_BEAM_PRO_1/);
  assert.match(r.error, /token/i);
});

// Guessing here would drive the wrong phone — the one on the desk rather than the one in the
// cradle — and produce a capture that looks fine until someone opens the photos.
test('two configured phones and no choice made is a question, not a coin toss', () => {
  const env = { ANDROID_MCP_TOKEN_TAB_S8_ULTRA: 'a', ANDROID_MCP_TOKEN_BEAM_PRO_1: 'b' };
  const r = resolveDevice({ request: {}, env, devices: DEVICES });
  assert.equal(r.ok, false);
  assert.match(r.error, /More than one phone/);
  assert.match(r.remediation, /ANDROID_MCP_DEVICE=/);
});

test('an unknown device name is refused with the list of known ones', () => {
  const r = resolveDevice({ request: { device: 'pixel-9' }, env: { ANDROID_MCP_TOKEN_BEAM_PRO_1: SECRET }, devices: DEVICES });
  assert.equal(r.ok, false);
  assert.match(r.error, /pixel-9/);
  assert.match(r.remediation, /beam-pro-1, tab-s8-ultra/);
});

// A refusal is the one path that gets pasted into a chat window, a ticket, or a screenshot.
test('no refusal ever carries a token value', () => {
  const env = {
    ANDROID_MCP_TOKEN: SECRET,
    ANDROID_MCP_TOKEN_TAB_S8_ULTRA: SECRET,
    ANDROID_MCP_TOKEN_BEAM_PRO_1: SECRET,
  };
  const refusals = [
    resolveDevice({ request: {}, env: {}, devices: DEVICES }),
    resolveDevice({ request: { device: 'beam-pro-1' }, env: {}, devices: DEVICES }),
    resolveDevice({ request: {}, env, devices: DEVICES }),
    resolveDevice({ request: { device: 'pixel-9' }, env, devices: DEVICES }),
  ];
  for (const r of refusals) {
    assert.equal(r.ok, false);
    assert.ok(!JSON.stringify(r).includes(SECRET), `refusal leaked a token: ${r.error}`);
  }
});

// The tracked .mcp.json names no host: each url is a ${ANDROID_MCP_URL_<DEVICE>} placeholder that
// Claude Code expands from its environment and this backend expands from process.env over .env.
const PLACEHOLDER_MCP_JSON = {
  mcpServers: {
    'android-beam-pro-1': {
      type: 'http',
      url: '${ANDROID_MCP_URL_BEAM_PRO_1}',
      headers: { Authorization: 'Bearer ${ANDROID_MCP_TOKEN_BEAM_PRO_1}' },
    },
    'android-tab-s9-ultra': {
      type: 'http',
      url: '${ANDROID_MCP_URL_TAB_S9_ULTRA:-http://127.0.0.1:8081/mcp}',
      headers: { Authorization: 'Bearer ${ANDROID_MCP_TOKEN_TAB_S9_ULTRA}' },
    },
  },
};

test('expandEnvRefs expands ${VAR} and ${VAR:-default}, and leaves an unset one as written', () => {
  assert.equal(expandEnvRefs('http://${H}:8080/mcp', { H: 'box.example.ts.net' }), 'http://box.example.ts.net:8080/mcp');
  assert.equal(expandEnvRefs('${U:-http://127.0.0.1:1/mcp}', {}), 'http://127.0.0.1:1/mcp');
  assert.equal(expandEnvRefs('${U:-http://127.0.0.1:1/mcp}', { U: 'http://x/mcp' }), 'http://x/mcp');
  assert.equal(expandEnvRefs('${U}', {}), '${U}');
  assert.equal(expandEnvRefs('${U}', { U: '' }), '${U}', 'a blank value is not an address');
  assert.equal(expandEnvRefs('http://plain.example/mcp', {}), 'http://plain.example/mcp');
});

test('a placeholder url is read from the environment, so the tracked file can name no host', () => {
  const env = { ANDROID_MCP_URL_BEAM_PRO_1: 'http://beam-pro-1.example.ts.net:8080/mcp', ANDROID_MCP_TOKEN_BEAM_PRO_1: SECRET };
  const devices = parseMcpDevices(PLACEHOLDER_MCP_JSON, env);
  const beam = devices.find((d) => d.name === 'beam-pro-1');
  assert.equal(beam.url, 'http://beam-pro-1.example.ts.net:8080/mcp');
  assert.equal(beam.tokenEnv, 'ANDROID_MCP_TOKEN_BEAM_PRO_1');
  assert.equal('urlVar' in beam, false);
  assert.equal(devices.find((d) => d.name === 'tab-s9-ultra').url, 'http://127.0.0.1:8081/mcp', 'the default applies');
  const r = resolveDevice({ request: {}, env, devices });
  assert.equal(r.ok, true);
  assert.equal(r.url, 'http://beam-pro-1.example.ts.net:8080/mcp');
  assert.equal(r.token, SECRET);
  assert.equal(r.source, '.mcp.json android-beam-pro-1 (the only device with ANDROID_MCP_TOKEN_BEAM_PRO_1 set)');
});

test('an unset url variable is refused by name, never sent a token, and never used as an address', () => {
  const devices = parseMcpDevices(PLACEHOLDER_MCP_JSON, {});
  const beam = devices.find((d) => d.name === 'beam-pro-1');
  assert.equal(beam.url, '');
  assert.equal(beam.urlVar, 'ANDROID_MCP_URL_BEAM_PRO_1');
  const env = { ANDROID_MCP_TOKEN_BEAM_PRO_1: SECRET };
  const refused = resolveDevice({ request: {}, env, devices });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /ANDROID_MCP_URL_BEAM_PRO_1/);
  assert.match(refused.remediation, /Export ANDROID_MCP_URL_BEAM_PRO_1/);
  assert.equal(JSON.stringify(refused).includes(SECRET), false);
  // Named, the same.
  assert.equal(resolveDevice({ request: { device: 'beam-pro-1' }, env, devices }).ok, false);
  // A URL on the request is not matched to the empty address, so the stored token stays home.
  const viaRequest = resolveDevice({ request: { deviceUrl: 'http://anything.example:8080/mcp' }, env, devices });
  assert.equal(viaRequest.ok, false);
  assert.equal(JSON.stringify(viaRequest).includes(SECRET), false);
  // The per-device override still works for a named phone whose entry is unresolved.
  const named = resolveDevice({
    request: { device: 'beam-pro-1' },
    env: { ...env, ANDROID_MCP_URL_BEAM_PRO_1: 'http://beam-pro-1.example.ts.net:8080/mcp' },
    devices,
  });
  assert.equal(named.ok, true);
  assert.equal(named.url, 'http://beam-pro-1.example.ts.net:8080/mcp');
});
