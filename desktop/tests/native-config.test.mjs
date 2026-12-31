import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RESOURCE_BUNDLES, SOLVER, xcodebuildArguments } from '../../scripts/native/build-splat-solver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(here, '../src-tauri/tauri.conf.json'), 'utf8'));
const pkg = JSON.parse(await readFile(path.join(here, '../package.json'), 'utf8'));

test('Scan desktop is a bundled Tauri app with a local development server', () => {
  assert.equal(config.productName, 'Companion Scan Editor');
  assert.equal(config.app.windows[0].title, 'Companion Scan Editor');
  assert.equal(config.identifier, 'computer.ci.scan.desktop');
  // vite.config.ts serves HTTPS; vite.http.config.ts is the plain-HTTP dev server the webview can load.
  assert.equal(config.build.devUrl, 'http://localhost:5199');
  assert.match(config.build.beforeDevCommand, /--config vite\.http\.config\.ts/);
  assert.equal(path.basename(config.build.frontendDist), 'dist');
  assert.equal(config.app.security.capabilities.includes('default'), true);
  assert.equal(config.build.serverUrl, undefined);
  assert.equal(pkg.devDependencies['@tauri-apps/cli'], '2.12.4');
});

test('the desktop app opens the editor, from a bundle of its own built without the PWA', () => {
  assert.equal(config.app.windows.length, 1);
  assert.equal(config.app.windows[0].url, 'viewer.html', 'the editor and viewer, not the phone scanner');
  assert.equal(config.build.beforeBuildCommand, 'node ../scripts/native/build-web.mjs desktop');
  assert.equal(path.resolve(here, '../src-tauri', config.build.frontendDist), path.resolve(here, '../dist'), 'desktop/dist, not the web build in dist/');
});

test('macOS explains local network access to the chosen Scan server when a phone uses the editor', async () => {
  const info = await readFile(path.join(here, '../src-tauri/Info.plist'), 'utf8');
  const reason = info.match(/<key>NSLocalNetworkUsageDescription<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  assert.ok(reason, 'give the local network prompt a purpose');
  assert.match(reason, /Scan server/i);
  assert.match(reason, /phone/i);
});

test('the window is made by the app, which on macOS lets the editor save a file', async () => {
  // Git for Windows can check the file out with CRLF, so the shape below is read with LF.
  const main = (await readFile(path.join(here, '../src-tauri/src/main.rs'), 'utf8')).replace(/\r\n/g, '\n').replace(/\/\/.*$/gm, '');
  // Tauri makes a window it finds in the config before the app can give it a download handler, so the two go together:
  // with one alone there would be no window, or two.
  assert.equal(config.app.windows[0].create, false);
  const made = main.slice(main.indexOf('WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?;'));
  assert.match(made, /^WebviewWindowBuilder[^\n]+\n\s*#\[cfg\(target_os = "macos"\)\]\n\s*let window = window\.on_download\(\|_webview, _event\| true\);\n\s*window\.build\(\)\?;/);
  assert.match(await readFile(path.join(here, '../src-tauri/Info.plist'), 'utf8'), /<key>NSDownloadsFolderUsageDescription<\/key>\s*<string>[^<]+<\/string>/);
});

test('the editor\'s style attributes run under the policy, and its font comes from the app', async () => {
  const csp = config.app.security.csp;
  // A nonce in style-src switches 'unsafe-inline' off, and with it every style attribute the pages use.
  assert.deepEqual(config.app.security.dangerousDisableAssetCspModification, ['style-src']);
  assert.match(csp, /style-src 'self' 'unsafe-inline';/);
  // Manrope is served from /fonts/ by public/styles/app.css, so no page loads a font stylesheet from a CDN, and no
  // inline handler needs allowing by its hash.
  assert.doesNotMatch(csp, /fonts\.googleapis\.com|unsafe-hashes/);
  for (const page of ['viewer.html', 'index.html']) {
    const html = await readFile(path.join(here, '../..', page), 'utf8');
    assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/, `${page} asks no font CDN`);
    assert.doesNotMatch(html, /\son[a-z]+="/, `${page} has no inline handler the policy would block`);
  }
});

test('Scan desktop policy keeps TLS for remote services and WebAssembly for local inference', () => {
  const csp = config.app.security.csp;
  assert.match(csp, /connect-src[^;]*https:/);
  assert.doesNotMatch(csp, /connect-src[^;]*\shttp:(\s|;|$)/, 'no plain http to remote hosts');
  assert.match(csp, /connect-src[^;]*ipc: http:\/\/ipc\.localhost/, 'the IPC protocol, so plugins need no postMessage fallback');
  // Spark (the splat renderer) and three's zstd decoder fetch their WebAssembly from data: URLs.
  assert.match(csp, /connect-src[^;]*\sdata:(\s|;|$)/, 'WebAssembly that ships as a data: URL');
  assert.match(csp, /script-src[^;]*wasm-unsafe-eval/);
});

/** The sources of one directive of the policy, or undefined when it is not set. */
const sources = (directive) => config.app.security.csp.split(';').map((part) => part.trim().split(/\s+/)).find(([name]) => name === directive)?.slice(1);

test('a Scan server on this computer can be read and its map tiles shown', () => {
  // A Companion Portal sign-in can save http://localhost:<port> (savedServerAddress in src/shared/api-base.ts). The map
  // loads its tiles from there as images (src/geo/basemap-layer.ts).
  for (const directive of ['connect-src', 'img-src']) assert.ok(sources(directive).includes('http://localhost:*'), directive);
  assert.ok(!sources('img-src').includes('http:'), 'no picture over plain http from another computer');
});

test('the window may frame one site, the public Pascal viewer that "Check floor plan" previews', async () => {
  const viewer = await readFile(path.join(here, '../../src/viewer/pascal-viewer.ts'), 'utf8');
  const published = viewer.match(/^const published = '(https:\/\/[^']+)'/m)?.[1];
  assert.ok(published, 'where pascal-viewer.ts takes a model from');
  assert.deepEqual(sources('frame-src'), [new URL(published).origin]);
  // WebKit asks the app about a frame's address too (src-tauri/src/main.rs, is_embedded_viewer).
  assert.match(await readFile(path.join(here, '../src-tauri/src/main.rs'), 'utf8'), new RegExp(`host_str\\(\\) == Some\\("${new URL(published).host}"\\)`));
});

test('desktop build generates all required platform icons', () => {
  assert.deepEqual(config.bundle.icon, ['icons/32x32.png', 'icons/128x128.png', 'icons/128x128@2x.png', 'icons/icon.icns', 'icons/icon.ico']);
  assert.match(pkg.scripts.icons, /^tauri icon app-icon\.png /);
  assert.match(pkg.scripts.build, /npm run icons && tauri build/);
});

// Earlier builds installed as companion-scan or scan-editor. The MSI keeps the upgrade code Tauri derived from the old name;
// deb and rpm replace both packages, so the new build upgrades either one in place.
test('a build under the new name replaces an installed Companion Scan', () => {
  assert.equal(config.bundle.windows.wix.upgradeCode, 'dc662131-829b-56e5-ac01-0ed6ead45284');
  assert.deepEqual(config.bundle.linux.deb.replaces, ['companion-scan', 'scan-editor']);
  assert.deepEqual(config.bundle.linux.deb.conflicts, ['companion-scan', 'scan-editor']);
  assert.deepEqual(config.bundle.linux.rpm.obsoletes, ['companion-scan', 'scan-editor']);
});

test('both Linux launchers pass the sign-in URI to the editor as a single argument', async () => {
  for (const kind of ['deb', 'rpm']) {
    const template = config.bundle.linux[kind].desktopTemplate;
    assert.ok(template, `${kind} needs a URI-aware launcher`);
    const entry = await readFile(path.join(here, '../src-tauri', template), 'utf8');
    assert.deepEqual(entry.match(/^Exec=.*$/gm), ['Exec={{exec}} %u']);
    assert.deepEqual(entry.match(/^MimeType=.*$/gm), ['MimeType={{mime_type}}']);
  }
});

const capabilities = JSON.parse(await readFile(path.join(here, '../src-tauri/capabilities/default.json'), 'utf8'));
const cargoToml = await readFile(path.join(here, '../src-tauri/Cargo.toml'), 'utf8');
const mainRs = await readFile(path.join(here, '../src-tauri/src/main.rs'), 'utf8');

test('the Rust crates are pinned to published versions, tauri-build to the one Cargo.lock holds', async () => {
  const lock = await readFile(path.join(here, '../src-tauri/Cargo.lock'), 'utf8');
  const locked = (name) => lock.match(new RegExp(`name = "${name}"\r?\nversion = "([^"]+)"`))?.[1];
  for (const name of ['tauri', 'tauri-build', 'tauri-plugin-deep-link', 'tauri-plugin-opener', 'tauri-plugin-single-instance', 'serde', 'libc', 'rfd',
    'hyper', 'hyper-util', 'hyper-rustls', 'tokio-rustls', 'tokio', 'http-body-util', 'rcgen', 'if-addrs', 'gethostname']) {
    const pinned = cargoToml.match(new RegExp(`^${name} = (?:\{ version = )?"=([^"]+)"`, 'm'))?.[1];
    assert.ok(pinned, `${name} is pinned with =`);
    assert.equal(locked(name), pinned, `${name}: Cargo.toml and Cargo.lock agree`);
  }
  assert.match(cargoToml, /tauri-plugin-single-instance = \{[^}]*features = \["deep-link"\]/, 'a second launch hands its link to the first');
});

test('sign-in comes back through the desktop app scheme, and the app opens only https pages outside itself', () => {
  assert.equal(config.app.withGlobalTauri, true, 'src/shared/shell-sign-in.ts reads window.__TAURI__');
  assert.deepEqual(config.plugins['deep-link'].desktop.schemes, ['computer.ci.scan.desktop']);
  assert.deepEqual(capabilities.windows, ['main']);
  const opener = capabilities.permissions.filter((p) => (typeof p === 'string' ? p : p.identifier).startsWith('opener:'));
  assert.deepEqual(opener, [{ identifier: 'opener:allow-open-url', allow: [{ url: 'https://*' }] }], 'no file paths, no plain http');
  assert.ok(capabilities.permissions.includes('deep-link:default'));
  const singleInstance = mainRs.indexOf('tauri_plugin_single_instance::init');
  assert.ok(singleInstance > 0 && singleInstance < mainRs.indexOf('tauri_plugin_deep_link::init'), 'single-instance is registered first');
});

test('the README says how the Windows installers bring WebView2', async () => {
  const windows = JSON.parse(await readFile(path.join(here, '../src-tauri/tauri.windows.conf.json'), 'utf8'));
  assert.equal(windows.bundle.windows.webviewInstallMode.type, 'offlineInstaller');
  const readme = (await readFile(path.join(here, '../README.md'), 'utf8')).replace(/\s+/g, ' ');
  assert.match(readme, /WebView2 on Windows \(the installers carry it/);
  assert.doesNotMatch(readme, /installer fetches it/);
});

// ── "Solve on this Mac" (macOS only) ──

const mac = JSON.parse(await readFile(path.join(here, '../src-tauri/tauri.macos.conf.json'), 'utf8'));
const solve = JSON.parse(await readFile(path.join(here, '../src-tauri/capabilities/splat-solve.json'), 'utf8'));
const buildRs = await readFile(path.join(here, '../src-tauri/build.rs'), 'utf8');
const solveRs = await readFile(path.join(here, '../src-tauri/src/splat_solve.rs'), 'utf8');

test('the macOS app builds its splat solver and carries it with the two resource bundles it loads', () => {
  assert.equal(mac.build.beforeBuildCommand, 'node ../scripts/native/build-web.mjs desktop && node ../scripts/native/build-splat-solver.mjs');
  const files = mac.bundle.macOS.files;
  assert.deepEqual(files, {
    [`MacOS/${SOLVER}`]: `binaries/${SOLVER}`,
    ...Object.fromEntries(RESOURCE_BUNDLES.map((name) => [`Resources/${name}`, `binaries/${name}`])),
  });
  assert.equal(mac.bundle.macOS.signingIdentity, undefined, 'the ad-hoc signing of tauri.conf.json stands');
  assert.ok(xcodebuildArguments().includes('-onlyUsePackageVersionsFromResolvedFile'), 'the pinned packages');
  assert.ok(xcodebuildArguments().includes('CLANG_ENABLE_CODE_COVERAGE=NO'), 'not an instrumented build');
  // Windows and Linux builds read tauri.conf.json alone.
  assert.equal(config.bundle.externalBin, undefined);
  assert.deepEqual(config.bundle.resources, { '../served-web/': 'web/' }, 'the scanner served to phones, and nothing else');
  assert.deepEqual(config.app.security.capabilities, ['default']);
});

test('only the macOS window may call the splat commands, and it may call nothing else new', async () => {
  assert.deepEqual(mac.app.security.capabilities, ['default', 'splat-solve']);
  assert.deepEqual(solve.platforms, ['macOS']);
  assert.deepEqual(solve.windows, ['main']);
  assert.equal(solve.remote, undefined, 'the app\'s own pages only');
  const commands = [...buildRs.matchAll(/"(splat_solve_[a-z]+)"/g)].map((m) => m[1]);
  assert.equal(commands.length, 8);
  assert.deepEqual(solve.permissions, commands.map((name) => `allow-${name.replaceAll('_', '-')}`));
  const handled = solveRs.slice(solveRs.indexOf('generate_handler!['), solveRs.indexOf('])', solveRs.indexOf('generate_handler![')));
  assert.deepEqual([...handled.matchAll(/\b(splat_solve_[a-z]+)/g)].map((m) => m[1]).sort(), [...commands].sort());
  assert.deepEqual(capabilities.permissions.filter((p) => JSON.stringify(p).includes('splat')), [], 'nothing added to the default');
  assert.doesNotMatch(cargoToml, /tauri-plugin-(shell|fs|dialog|process)/, 'no general file, process or dialog access for the page');
});

test('the commands are macOS only, and start only the bundled solver', () => {
  assert.match(mainRs, /#\[cfg\(target_os = "macos"\)\]\r?\nmod splat_solve;/);
  assert.equal(solveRs.match(/Command::new\(/g).length, 2, 'the check and the solve');
  assert.equal(solveRs.match(/Command::new\(path\)/g).length, 2, 'both run solver_path()\'s program');
  assert.match(cargoToml, /\[target\.'cfg\(target_os = "macos"\)'\.dependencies\]\r?\nlibc = "=[^"]+"\r?\nrfd =/);
});

// ── The scanner served to phones (every platform) ──

const phoneRs = await readFile(path.join(here, '../src-tauri/src/phone_server.rs'), 'utf8');

test('the app can start, stop and ask about its phone server, and nothing about it is off the app\'s own pages', () => {
  const commands = ['phone_server_start', 'phone_server_stop', 'phone_server_status'];
  assert.deepEqual([...buildRs.matchAll(/"(phone_server_[a-z]+)"/g)].map((m) => m[1]), commands);
  assert.deepEqual(capabilities.permissions.filter((p) => typeof p === 'string' && p.startsWith('allow-')), commands.map((name) => `allow-${name.replaceAll('_', '-')}`));
  assert.equal(capabilities.remote, undefined, "the app's own pages only");
  // Both registrations name them: a builder takes one invoke_handler.
  for (const [file, source] of [['main.rs', mainRs], ['splat_solve.rs', solveRs]]) {
    const handled = source.slice(source.indexOf('generate_handler!['), source.indexOf('])', source.indexOf('generate_handler![')));
    for (const name of commands) assert.match(handled, new RegExp(`\\b${name}\\b`), `${file} handles ${name}`);
  }
  assert.match(mainRs, /\.manage\(phone_server::PhoneServer::default\(\)\)/);
});

test('the phone server is off until asked, speaks only TLS, and adds no sign-in of its own', () => {
  assert.doesNotMatch(mainRs, /phone_server::start\(|phone_server_start\(app/, 'nothing starts it at launch');
  assert.doesNotMatch(phoneRs, /Command::new\(/, 'it runs no program');
  assert.doesNotMatch(phoneRs, /AUTHORIZATION|header::COOKIE/, 'it adds no credential: a phone has only what its link gives it');
  assert.match(phoneRs, /for name in \["origin"\]\.into_iter\(\)\.chain\(CALLER_FORWARDING\) \{\r?\n\s*headers\.remove\(name\);/, 'the phone\'s Origin and forwarding claims are dropped');
  assert.match(phoneRs, /const CALLER_FORWARDING: \[&str; 5\] =\s*\["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port"\];/, 'every forwarding header a phone can send is among them');
  assert.match(phoneRs, /set\("x-forwarded-for", &peer\.to_string\(\)\);/, 'the Scan server gets the address that connected here in their place');
});
