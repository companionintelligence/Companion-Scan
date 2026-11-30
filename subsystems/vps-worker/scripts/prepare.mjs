#!/usr/bin/env node
// Prepares the pinned upstream trees the worker image is built from (wave 22, ticket 0001).
//
//   node subsystems/vps-worker/scripts/prepare.mjs [--check] [--reset] [--pin <file>]
//        [--openvps-src <url|path>] [--hloc-src <url|path>]
//
// 1. Clones OpenVPS and HLOC into OPENVPS_DIR and HLOC_DIR (default work/openvps and work/hloc,
//    gitignored), each at the commit pin.json names, with LF line endings whatever
//    core.autocrlf says, and checks HEAD equals the pin.
// 2. Initialises only HLOC's third_party/SuperGluePretrainedNetwork submodule, at the commit
//    HLOC's tree records. The other three are not needed.
// 3. Applies the patches in pin.json's order (patches/NNNN-<id>.patch), each with
//    `git apply --check`, then `git apply`. Each patch is first checked against the pinned tree
//    in a scratch index, so a re-run recognises a tree that already carries exactly these
//    patches and leaves it alone.
//
// --check changes nothing: it verifies the clones and the patches and fails if either is off.
// --reset discards local changes in the OpenVPS clone before patching.
// Sources default to GitHub. OPENVPS_SRC and HLOC_SRC (or the flags) may name a local clone.
// Node built-ins only; git must be on PATH. Never runs upstream code.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SUBSYSTEM = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SOURCES = {
  openvps: 'https://github.com/OpenArCloud/openvps.git',
  hloc: 'https://github.com/cvg/Hierarchical-Localization.git',
};
// Owner decision (2026-11-30): only this submodule of HLOC is needed.
const HLOC_SUBMODULES = ['third_party/SuperGluePretrainedNetwork'];
const SHA_RE = /^[0-9a-f]{40}$/;
const PATCH_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
// Every git call in a clone runs with these, so a Windows checkout gets the bytes the image gets.
const GIT_CONFIG = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'core.safecrlf=false'];

export function parseArgs(argv) {
  const opts = { check: false, reset: false, pin: join(SUBSYSTEM, 'pin.json'), sources: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--check') opts.check = true;
    else if (a === '--reset') opts.reset = true;
    else if (a === '--pin') opts.pin = resolve(value());
    else if (a === '--openvps-src') opts.sources.openvps = value();
    else if (a === '--hloc-src') opts.sources.hloc = value();
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

// pin.json names each upstream commit, the repositories, and the patches in order. A commit may be
// a string or { commit }; a patch may be an id or { id, patch, upstreamFiles }.
export function readPin(file) {
  let pin;
  try {
    pin = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read ${file}: ${err.message}`);
  }
  const commitOf = (v) => (typeof v === 'string' ? v : v && (v.commit ?? v.sha));
  const upstream = pin.upstream ?? pin;
  const commits = { openvps: commitOf(upstream.openvps), hloc: commitOf(upstream.hloc) };
  for (const [name, sha] of Object.entries(commits)) {
    if (typeof sha !== 'string' || !SHA_RE.test(sha)) {
      throw new Error(`pin.json: upstream.${name} must be a full 40-character commit`);
    }
  }
  if (!Array.isArray(pin.patches) || pin.patches.length === 0) {
    throw new Error('pin.json: patches must list the patch ids in order');
  }
  const patches = pin.patches.map((p, i) => {
    const id = typeof p === 'string' ? p : p && p.id;
    if (typeof id !== 'string' || !PATCH_ID_RE.test(id)) throw new Error(`pin.json: patches[${i}] has no valid id`);
    const files = typeof p === 'object' && p ? p.upstreamFiles ?? p.files ?? null : null;
    if (files !== null && !(Array.isArray(files) && files.every((f) => typeof f === 'string'))) {
      throw new Error(`pin.json: patches[${i}].upstreamFiles must be a list of upstream paths`);
    }
    const expected = `${String(i + 1).padStart(4, '0')}-${id}.patch`;
    const declared = typeof p === 'object' && p && typeof p.patch === 'string' ? p.patch.replace(/\\/g, '/') : null;
    if (declared !== null && declared !== `patches/${expected}`) {
      throw new Error(`pin.json: patches[${i}].patch is ${declared}; the ${i + 1}th patch, ${id}, is patches/${expected}`);
    }
    return { id, files, file: expected };
  });
  if (new Set(patches.map((p) => p.id)).size !== patches.length) throw new Error('pin.json: a patch id repeats');
  const repos = {};
  for (const name of ['openvps', 'hloc']) {
    const url = pin.repos && pin.repos[name];
    if (url !== undefined && (typeof url !== 'string' || !url)) throw new Error(`pin.json: repos.${name} must be a URL`);
    if (url) repos[name] = url;
  }
  return { commits, patches, repos };
}

function git(cwd, args, { input, env, allowFail = false } = {}) {
  const res = spawnSync('git', [...GIT_CONFIG, ...args], {
    cwd,
    input,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: 'utf8',
    shell: false,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) throw new Error(`git ${args[0]}: ${res.error.message}`);
  if (res.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${(res.stderr || res.stdout).trim()}`);
  }
  return { ok: res.status === 0, out: (res.stdout || '').trim(), err: (res.stderr || '').trim() };
}

// The files a unified diff touches, from its +++/--- headers.
export function patchFiles(text) {
  const files = new Set();
  for (const line of text.split('\n')) {
    const m = /^(?:\+\+\+|---) (?:a|b)\/(.+)$/.exec(line);
    if (m) files.add(m[1]);
  }
  return [...files].sort();
}

// Patches are read as LF whatever the checkout did to them, so `git apply` sees upstream's bytes.
function readPatch(file) {
  return readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function loadPatches(patchDir, pinned) {
  const present = existsSync(patchDir) ? readdirSync(patchDir).filter((f) => f.endsWith('.patch')).sort() : [];
  const expected = pinned.map((p) => p.file);
  const stray = present.filter((f) => !expected.includes(f));
  if (stray.length) throw new Error(`patches/ holds files pin.json does not list: ${stray.join(', ')}`);
  return pinned.map((p) => {
    const path = join(patchDir, p.file);
    if (!existsSync(path)) throw new Error(`Missing patch for ${p.id}: patches/${p.file}`);
    const text = readPatch(path);
    const files = patchFiles(text);
    if (files.length === 0) throw new Error(`patches/${p.file} is not a unified diff`);
    if (p.files) {
      // A patch may not change a file pin.json does not list for it. A listed file it leaves alone is
      // only reported: the list then says more than the patch does.
      const unlisted = files.filter((f) => !p.files.includes(f));
      if (unlisted.length) throw new Error(`patches/${p.file} changes ${unlisted.join(', ')}, which pin.json does not list for ${p.id}`);
      const untouched = p.files.filter((f) => !files.includes(f));
      if (untouched.length) console.warn(`warning: pin.json lists ${untouched.join(', ')} for ${p.id}, which its patch does not change`);
    }
    return { ...p, text, files };
  });
}

function isRepo(dir) {
  return existsSync(join(dir, '.git'));
}

function head(dir) {
  return git(dir, ['rev-parse', 'HEAD'], { allowFail: true }).out;
}

// Clone `src` at `sha` into `dir` (shallow, the one commit), or check an existing clone.
function ensureClone(name, dir, src, sha, { check, reset }) {
  if (!isRepo(dir)) {
    if (check) throw new Error(`${name}: no clone at ${dir}; run prepare.mjs without --check`);
    console.log(`${name}: cloning ${sha} from ${src}`);
    git(SUBSYSTEM, ['init', '-q', dir]);
  }
  // Local config, so plain `git` in the clone keeps LF too.
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'core.eol', 'lf']);
  if (head(dir) !== sha) {
    if (check) throw new Error(`${name}: HEAD is ${head(dir) || 'unborn'}, not the pin ${sha}`);
    const remote = git(dir, ['remote', 'get-url', 'origin'], { allowFail: true });
    if (!remote.ok) git(dir, ['remote', 'add', 'origin', src]);
    else if (remote.out !== src) git(dir, ['remote', 'set-url', 'origin', src]);
    git(dir, ['fetch', '-q', '--depth', '1', '--no-tags', 'origin', sha]);
    const dirty = git(dir, ['status', '--porcelain', '--untracked-files=no', '--ignore-submodules=all']).out;
    if (dirty && head(dir) && !reset) throw new Error(`${name}: local changes in ${dir}; run with --reset to discard them`);
    git(dir, ['checkout', '-q', '--force', '--detach', sha]);
  }
  const now = head(dir);
  if (now !== sha) throw new Error(`${name}: HEAD is ${now}, not the pin ${sha}`);
  console.log(`${name}: HEAD ${now} (pin)`);
}

function ensureSubmodules(dir, sha, { check }) {
  const result = [];
  for (const path of HLOC_SUBMODULES) {
    const recorded = git(dir, ['ls-tree', sha, '--', path]).out.split(/\s+/)[2];
    if (!recorded || !SHA_RE.test(recorded)) throw new Error(`hloc: ${path} is not a submodule at the pin`);
    const subdir = join(dir, path);
    let current = isRepo(subdir) ? head(subdir) : '';
    if (current !== recorded) {
      if (check) throw new Error(`hloc: ${path} is at ${current || 'nothing'}, not ${recorded}`);
      git(dir, ['submodule', 'update', '--init', '--depth', '1', '--', path]);
      current = head(subdir);
    }
    if (current !== recorded) throw new Error(`hloc: ${path} is at ${current}, not ${recorded}`);
    git(subdir, ['config', 'core.autocrlf', 'false']);
    git(subdir, ['config', 'core.eol', 'lf']);
    // A checkout made with core.autocrlf=true has CRLF text; rewrite it from the index as LF.
    const eol = git(subdir, ['ls-files', '--eol']).out;
    if (/\sw\/crlf\s/.test(eol)) {
      if (check) throw new Error(`hloc: ${path} has CRLF files; run prepare.mjs without --check`);
      git(subdir, ['rm', '-r', '-q', '--cached', '.']);
      git(subdir, ['reset', '-q', '--hard']);
    }
    const dirty = git(subdir, ['status', '--porcelain']).out;
    if (dirty) throw new Error(`hloc: ${path} has local changes`);
    console.log(`hloc: submodule ${path} at ${current} (as HLOC's tree records)`);
    result.push({ path, commit: current });
  }
  return result;
}

// The tree the clone should hold: the pin with every patch applied, built in a scratch index so
// that nothing in the clone changes.
function expectedTree(dir, sha, patches) {
  const scratch = mkdtempSync(join(tmpdir(), 'vps-prepare-'));
  const env = { GIT_INDEX_FILE: join(scratch, 'index') };
  try {
    git(dir, ['read-tree', sha], { env });
    const pinTree = git(dir, ['write-tree'], { env }).out;
    for (const p of patches) {
      const checked = git(dir, ['apply', '--cached', '--check', '-'], { env, input: p.text, allowFail: true });
      if (!checked.ok) throw new Error(`Patch ${p.id} does not apply to the pinned tree: ${checked.err}`);
      git(dir, ['apply', '--cached', '-'], { env, input: p.text });
      console.log(`openvps: ${p.file} passes git apply --check (${p.files.join(', ')})`);
    }
    return { pinTree, patchedTree: git(dir, ['write-tree'], { env }).out };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// The tree the clone's working directory holds now (tracked and untracked, minus ignored files).
function workingTree(dir, sha) {
  const scratch = mkdtempSync(join(tmpdir(), 'vps-prepare-'));
  const env = { GIT_INDEX_FILE: join(scratch, 'index') };
  try {
    git(dir, ['read-tree', sha], { env });
    git(dir, ['add', '-A', '.'], { env });
    return git(dir, ['write-tree'], { env }).out;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function applyPatches(dir, sha, patches, { check, reset }) {
  const { pinTree, patchedTree } = expectedTree(dir, sha, patches);
  let tree = workingTree(dir, sha);
  if (tree === patchedTree) {
    console.log(`openvps: already carries the ${patches.length} patches, in order`);
    return 'already-applied';
  }
  if (check) throw new Error('openvps: the clone does not hold the pin with exactly these patches');
  if (tree !== pinTree) {
    if (!reset) throw new Error('openvps: the clone has changes that are not the patches; run with --reset to discard them');
    git(dir, ['checkout', '-q', '--force', '--detach', sha]);
    git(dir, ['clean', '-q', '-fdx']);
    tree = workingTree(dir, sha);
    if (tree !== pinTree) throw new Error('openvps: could not return the clone to the pin');
  }
  for (const p of patches) {
    git(dir, ['apply', '--check', '-'], { input: p.text });
    git(dir, ['apply', '-'], { input: p.text });
    console.log(`openvps: applied ${p.file}`);
  }
  if (workingTree(dir, sha) !== patchedTree) throw new Error('openvps: the patched clone is not the expected tree');
  return 'applied';
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log('Usage: node scripts/prepare.mjs [--check] [--reset] [--pin <file>] [--openvps-src <url|path>] [--hloc-src <url|path>]');
    return 0;
  }
  const { commits, patches: pinned, repos } = readPin(opts.pin);
  const patches = loadPatches(join(SUBSYSTEM, 'patches'), pinned);
  const dirs = {
    openvps: resolve(SUBSYSTEM, process.env.OPENVPS_DIR || 'work/openvps'),
    hloc: resolve(SUBSYSTEM, process.env.HLOC_DIR || 'work/hloc'),
  };
  const sources = {
    openvps: opts.sources.openvps || process.env.OPENVPS_SRC || repos.openvps || DEFAULT_SOURCES.openvps,
    hloc: opts.sources.hloc || process.env.HLOC_SRC || repos.hloc || DEFAULT_SOURCES.hloc,
  };
  ensureClone('openvps', dirs.openvps, sources.openvps, commits.openvps, opts);
  ensureClone('hloc', dirs.hloc, sources.hloc, commits.hloc, opts);
  const hlocDirty = git(dirs.hloc, ['status', '--porcelain', '--ignore-submodules=all']).out;
  if (hlocDirty) throw new Error('hloc: the clone has local changes; HLOC is used unpatched');
  ensureSubmodules(dirs.hloc, commits.hloc, opts);
  applyPatches(dirs.openvps, commits.openvps, patches, opts);
  console.log(`ok: openvps ${commits.openvps}, hloc ${commits.hloc}, patches ${patches.map((p) => p.id).join(', ')}`);
  if (!opts.check) {
    console.log('Build the image from the repository root with:');
    console.log('  docker build -f subsystems/vps-worker/docker/Dockerfile \\');
    console.log('    --build-context openvps=subsystems/vps-worker/work/openvps \\');
    console.log('    --build-context hloc=subsystems/vps-worker/work/hloc \\');
    console.log('    -t companion-scan-vps-worker:local subsystems/vps-worker');
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(`prepare: ${err.message}`);
    process.exitCode = 1;
  }
}
