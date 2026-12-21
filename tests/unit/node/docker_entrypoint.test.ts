/**
 * The Docker image runs the server as its node user, not root (scripts/docker-entrypoint.sh). Started as root, the
 * entrypoint gives node the folders the server writes, then runs the command through setpriv as node. An install whose
 * data folders a root container made keeps working that way. When it cannot give them (a mount that refuses chown), the
 * server runs as root as before and says so. Started as another user it changes nothing.
 *
 * The script runs here with stand-in `id`, `find` and `setpriv` first on PATH, in a scratch working folder: `id` says
 * root or not, `find` records the folders it is asked to walk (and fails when told to) and `setpriv` records how it was
 * called before it runs the command. Its folders are held to the data settings server/main.ts reads. The Dockerfile is
 * held to running it. That the walk and setpriv work on a real install was shown on the published image (f0a3d376) with folders
 * a root container had written: see the commit that added this test.
 *
 *   node --no-warnings --test tests/unit/node/docker_entrypoint.test.ts
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRIPT = join(ROOT, 'scripts', 'docker-entrypoint.sh')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'docker-entrypoint-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

let runs = 0

/** An executable shell script at `file`. */
function script(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}

/**
 * The entrypoint as the image runs it (`/bin/sh docker-entrypoint.sh <command>`), as root unless `uid` says otherwise,
 * with `env` set. The command prints who it runs as. `findFails` makes the stand-in find fail, as chown does on a
 * read-only mount.
 */
function entrypoint({ uid = 0, env = {}, findFails = false }: { uid?: number; env?: Record<string, string>; findFails?: boolean } = {}) {
  const cwd = join(SCRATCH, `app-${++runs}`)
  const bin = join(SCRATCH, `bin-${runs}`)
  const calls = join(bin, 'calls')
  mkdirSync(cwd, { recursive: true })
  script(join(bin, 'id'), `echo ${uid}`)
  script(join(bin, 'find'), `echo "find $*" >> '${calls}'\n${findFails ? 'echo "chown: changing ownership of $1: Read-only file system" >&2; exit 1' : 'exit 0'}`)
  script(join(bin, 'setpriv'), `echo "setpriv $*" >> '${calls}'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"`)
  const run = spawnSync('/bin/sh', [SCRIPT, 'sh', '-c', 'echo "command ran: HOME=$HOME USER=$USER"'], {
    cwd,
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: '/root', USER: 'root', ...env },
  })
  const called = existsSync(calls) ? readFileSync(calls, 'utf8').trimEnd().split('\n') : []
  return {
    status: run.status,
    out: `${run.stdout}${run.stderr}`,
    cwd,
    walked: called.filter((call) => call.startsWith('find ')).map((call) => call.split(' ')[1]),
    finds: called.filter((call) => call.startsWith('find ')),
    setpriv: called.filter((call) => call.startsWith('setpriv ')),
  }
}

test('as root it gives node the default data folders, changing only what node does not own and following no link, then runs the command as node', () => {
  const run = entrypoint()
  assert.equal(run.status, 0, run.out)
  // .runtime/tls on its own as well: DEPLOY.md keeps the certificate on a volume there, which the walk of .runtime does not
  // enter (-xdev), so a key a root server made would stay root's and HTTPS would not start.
  assert.deepEqual(run.walked, ['./scans', './worlds', './summaries', './.runtime', './.runtime/tls'])
  for (const dir of run.walked) assert.ok(existsSync(join(run.cwd, dir)), `${dir} is made when missing, as the server would`)
  for (const call of run.finds) {
    assert.match(call, / -xdev \\?\( ! -user node -o ! -group node \\?\) -exec chown -h node:node \{\} \+$/, call)
  }
  assert.deepEqual(run.setpriv, ['setpriv --reuid=node --regid=node --init-groups -- sh -c echo "command ran: HOME=$HOME USER=$USER"'])
  assert.match(run.out, /command ran: HOME=\/home\/node USER=node/)
})

test('a data folder a setting moves is the one it gives, as is the folder of PROJECTS_FILE, but never the working folder or /', () => {
  const run = entrypoint({
    env: {
      SCANS_DIR: 'data/scans', SESSIONS_DIR: 'data/sessions', PROJECT_MEDIA_DIR: 'data/media', WORLDS_DIR: 'data/worlds',
      SUMMARIES_DIR: 'data/summaries', TLS_DIR: 'keys/tls', WORKER_GROUPS_DIR: 'state/groups', TILE_CACHE_DIR: 'cache/tiles',
      PROJECTS_FILE: 'places/projects.json',
    },
  })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.walked, [
    'data/scans', 'data/sessions', 'data/media', 'data/worlds', 'data/summaries', './.runtime', 'keys/tls', 'state/groups', 'cache/tiles', 'places',
  ])
  for (const projects of ['./projects.json', 'projects.json']) {
    assert.ok(!entrypoint({ env: { PROJECTS_FILE: projects } }).walked.includes('.'), `${projects}: the working folder is not given`)
  }
  const rooted = entrypoint({ env: { WORLDS_DIR: '/' } })
  assert.ok(!rooted.walked.includes('/'), 'WORLDS_DIR=/ does not hand the whole file system to node')
})

test('when a folder cannot be given, the server runs as root as before and says why', () => {
  const run = entrypoint({ findFails: true })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.setpriv, [], 'no drop to node: it could not write its data')
  assert.match(run.out, /Read-only file system/)
  assert.match(run.out, /\[entrypoint\] the node user could not have every file the server needs \(above\), so the server runs as root, as before this image/)
  assert.match(run.out, /command ran: HOME=\/root USER=root/)
})

test('a certificate of the operator\'s own that node cannot read keeps the server root, as before, so HTTPS still starts', () => {
  // The stand-in setpriv runs `test -r` as whoever runs this test, so a file at mode 000 is one that user cannot read.
  if (process.getuid?.() === 0) return // root reads any file: there is nothing here that it cannot read
  const certs = join(SCRATCH, 'certs')
  mkdirSync(certs, { recursive: true })
  writeFileSync(join(certs, 'cert.pem'), 'cert\n')
  writeFileSync(join(certs, 'key.pem'), 'key\n')
  const readable = entrypoint({ env: { TLS_CERT_FILE: join(certs, 'cert.pem'), TLS_KEY_FILE: join(certs, 'key.pem') } })
  assert.equal(readable.status, 0, readable.out)
  assert.ok(!readable.walked.includes(certs), 'the certificate folder is never given')
  assert.match(readable.out, /command ran: HOME=\/home\/node USER=node/, 'readable by node: the server runs as node')
  chmodSync(join(certs, 'key.pem'), 0o000)
  try {
    const closed = entrypoint({ env: { TLS_CERT_FILE: join(certs, 'cert.pem'), TLS_KEY_FILE: join(certs, 'key.pem') } })
    assert.equal(closed.status, 0, closed.out)
    assert.match(closed.out, new RegExp(`\\[entrypoint\\] the node user cannot read ${join(certs, 'key.pem')}, named by TLS_CERT_FILE or TLS_KEY_FILE`))
    assert.match(closed.out, /so the server runs as root, as before this image/)
    assert.match(closed.out, /command ran: HOME=\/root USER=root/)
  } finally {
    chmodSync(join(certs, 'key.pem'), 0o600)
  }
})

test('started as another user (docker run --user, a compose user: line) it changes nothing and runs the command', () => {
  const run = entrypoint({ uid: 1000 })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.finds, [])
  assert.deepEqual(run.setpriv, [])
  assert.match(run.out, /command ran: HOME=\/root USER=root/)
})

test('the folders it gives are every data folder the server writes, by the settings server/main.ts reads', () => {
  const entry = readFileSync(SCRIPT, 'utf8')
  const main = readFileSync(join(ROOT, 'server', 'main.ts'), 'utf8')
  const settings = new Set([...main.matchAll(/process\.env\.([A-Z_]+_DIR)\s*\?\?/g)].map((m) => m[1]!))
  settings.delete('STATIC_DIR') // the app bundle, which the server only reads
  assert.ok(settings.has('SCANS_DIR') && settings.has('WORLDS_DIR'), 'server/main.ts no longer reads its folders in the shape this test reads')
  // Two more the server writes, read outside main.ts: TLS_DIR (server/https_listen.ts) and PROJECTS_FILE (server/places_file.ts).
  for (const name of [...settings, 'TLS_DIR', 'PROJECTS_FILE']) assert.ok(entry.includes(`\${${name}:-`), `the entrypoint gives ${name}`)
  for (const [name, fallback] of [['SCANS_DIR', './scans'], ['WORLDS_DIR', './worlds'], ['SUMMARIES_DIR', './summaries']]) {
    assert.match(main, new RegExp(`process\\.env\\.${name}\\s*\\?\\? '${fallback.replace('.', '\\.')}'`), `${name} defaults to ${fallback}`)
    assert.ok(entry.includes(`"\${${name}:-${fallback}}"`), `the entrypoint gives ${fallback} when ${name} is unset`)
  }
  // Every default under .runtime is under the one folder the entrypoint gives whatever is set.
  for (const fallback of [...main.matchAll(/process\.env\.[A-Z_]+_DIR \?\? '(\.\/\.runtime\/[^']+)'/g)].map((m) => m[1]!)) {
    assert.ok(fallback.startsWith('./.runtime/'), fallback)
  }
  assert.match(readFileSync(join(ROOT, 'server', 'https_listen.ts'), 'utf8'), /DEFAULT_TLS_DIR = '\.\/\.runtime\/tls'/)
  assert.ok(entry.includes('"${TLS_DIR:-./.runtime/tls}"'), 'the entrypoint gives the TLS folder the server uses when TLS_DIR is unset')
  for (const file of ['Dockerfile', join('docs', 'operations', 'DEPLOY.md')]) {
    assert.match(readFileSync(join(ROOT, file), 'utf8'), /-v cscan-tls:\/app\/\.runtime\/tls\b/, `${file} keeps the certificate on a volume of its own`)
  }
})

test('the Docker image starts the server through the entrypoint, with no USER line, so the first step can be root', () => {
  const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8')
  const stages = dockerfile.split(/^FROM\b.*$/m)
  const server = stages[stages.length - 1] ?? ''
  assert.match(server, /^COPY scripts\/docker-entrypoint\.sh \.\/scripts\/docker-entrypoint\.sh$/m)
  assert.match(server, /^ENTRYPOINT \["\/bin\/sh", "\/app\/scripts\/docker-entrypoint\.sh"\]$/m)
  assert.match(server, /^CMD \["node", "server\/main\.ts"\]$/m)
  assert.match(server, /^WORKDIR \/app$/m, 'the entrypoint reads the default folders from /app, the working folder')
  assert.doesNotMatch(server, /^USER\b/m)
})
