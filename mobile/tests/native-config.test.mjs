import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = await readFile(path.join(here, '../capacitor.config.ts'), 'utf8');

test('Scan mobile bundles the app and uses the permanent-candidate identifier', () => {
  assert.match(config, /appId:\s*'com\.companionintelligence\.scan'/);
  assert.match(config, /appName:\s*'Companion Scan'/);
  assert.match(config, /webDir:\s*'www'/);
  assert.doesNotMatch(config, /server:\s*\{[^}]*url:/s);
});

test('Scan mobile denies cleartext networking and enables readable text zoom', () => {
  assert.match(config, /cleartext:\s*false/);
  assert.match(config, /zoomEnabled:\s*true/);
  assert.match(config, /CapacitorHttp:\s*\{\s*enabled:\s*false\s*\}/);
});

test('the Android system bars keep light icons on the dark Scan window in either system theme', async () => {
  const styles = await readFile(path.join(here, '../android/app/src/main/res/values/styles.xml'), 'utf8');
  assert.match(styles, /<style name="AppTheme\.NoActionBar"[^>]*>\s*<item name="android:windowBackground">@color\/colorPrimaryDark<\/item>/);
  assert.match(config, /SystemBars:\s*\{\s*style:\s*'DARK'/);
});

test('a shell build may leave VITE_API_BASE unset; a value it is given must be an https origin', async () => {
  const { apiBaseProblem } = await import('../scripts/check-api-base.mjs');
  assert.equal(apiBaseProblem(undefined), null, 'unset: the app asks for its server on first run');
  assert.equal(apiBaseProblem(''), null);
  assert.equal(apiBaseProblem('https://scan.example.ts.net'), null);
  assert.equal(apiBaseProblem('https://scan.example.ts.net/'), null);
  for (const bad of ['http://scan.example.ts.net', 'https://scan.example.ts.net/editor', 'https://scan.example.ts.net/?x=1', 'scan.example.ts.net']) {
    assert.match(apiBaseProblem(bad) ?? '', /https origin|origin, for example/, bad);
  }
});

test('a build with a forced AR runtime takes that runtime\'s own name, icon, package suffix, and auth scheme', async () => {
  const gradle = await readFile(path.join(here, '../android/app/build.gradle'), 'utf8');
  // The meta tag vite.config.ts writes into the bundle cap sync copies in, and the folder laid over src/main.
  assert.match(gradle, /<meta name="scan-ar-runtime" content="\(8thwall\|webxr\)"/);
  assert.match(gradle, /applicationIdSuffix forcedRuntimeSuffix/);
  assert.match(gradle, /forcedRuntime == '8thwall' \? '\.eighthwall'/);
  assert.match(gradle, /forcedRuntime == 'webxr' \? '\.webxr'/);
  assert.match(gradle, /manifestPlaceholders = \[authScheme: authScheme, scanOrientation: forcedRuntime == 'webxr' \? 'unspecified' : 'portrait'\]/);
  const appManifest = await readFile(path.join(here, '../android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.ok(appManifest.includes('android:screenOrientation="${scanOrientation}"'), 'only WebXR follows the headset display');
  assert.match(gradle, /debug\.res\.srcDir "src\/runtime-\$\{forcedRuntime\}\/res"/);
  assert.match(gradle, /release\.res\.srcDir "src\/runtime-\$\{forcedRuntime\}\/res"/);
  const { AR_RUNTIMES } = await import('../../scripts/native/build-web.mjs');
  assert.deepEqual(AR_RUNTIMES, ['8thwall', 'webxr'], 'build.gradle names each runtime a build can force');
  for (const runtime of AR_RUNTIMES) {
    const strings = await readFile(path.join(here, `../android/app/src/runtime-${runtime}/res/values/strings.xml`), 'utf8');
    assert.match(strings, /<string name="app_name">Scan [^<]+<\/string>/, runtime);
    assert.match(strings, /<string name="custom_url_scheme">com\.companionintelligence\.scan\.[^<]+<\/string>/, runtime);
  }
});
