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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultPlacesFile, resolvePlacesFile } from '../../../server/places_file.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRIPT = join(ROOT, 'scripts', 'docker-entrypoint.sh')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'docker-entrypoint-')))
after(() => rmSync(SCRATCH, { recursive: true, force: true }))

/** For the tests that run the entrypoint. */
const needsSh = { skip: process.platform === 'win32' && 'the entrypoint is a script of the Linux image, run here with /bin/sh' }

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
function entrypoint({ uid = 0, env = {}, findFails = false, before }: {
  uid?: number
  env?: Record<string, string>
  findFails?: boolean
  /** Lays out files in the working folder before the run. */
  before?: (cwd: string) => void
} = {}) {
  const cwd = join(SCRATCH, `app-${++runs}`)
  const bin = join(SCRATCH, `bin-${runs}`)
  const calls = join(bin, 'calls')
  mkdirSync(cwd, { recursive: true })
  before?.(cwd)
  script(join(bin, 'id'), `echo ${uid}`)
  if (process.platform === 'darwin') {
    // Debian's realpath -ms normalizes paths without requiring the target to
    // exist or following symlinks. macOS realpath lacks those options.
    symlinkSync(process.execPath, join(bin, 'node'))
    script(join(bin, 'realpath'), `[ "$#" -eq 3 ] && [ "$1" = -ms ] && [ "$2" = -- ] || exit 1
exec node -e 'console.log(require("node:path").resolve(process.argv[1]))' -- "$3"`)
  }
  script(join(bin, 'find'), `echo "find $*" >> '${calls}'\n${findFails ? 'echo "chown: changing ownership of $1: Read-only file system" >&2; exit 1' : 'exit 0'}`)
  script(join(bin, 'setpriv'), `echo "setpriv $*" >> '${calls}'\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"`)
  const run = spawnSync('/bin/sh', [SCRIPT, 'sh', '-c', 'echo "command ran: HOME=$HOME USER=$USER"'], {
    cwd,
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: '/root', USER: 'root', ...env },
  })
  const called = existsSync(calls) ? readFileSync(calls, 'utf8').trimEnd().split('\n') : []
  // The entrypoint walks each folder where it really is, so find is given the full path.
  const walkedReal = called.filter((call) => call.startsWith('find ')).map((call) => call.split(' ')[1]!)
  const asNode = called.filter((call) => call.startsWith('setpriv '))
  return {
    status: run.status,
    out: `${run.stdout}${run.stderr}`,
    cwd,
    walkedReal,
    /** The folders walked, from the working folder: `.` is the working folder itself. */
    walked: walkedReal.map((path) => relative(cwd, path) || '.'),
    finds: called.filter((call) => call.startsWith('find ')),
    /** The checks made as node (`setpriv … -- test …`). */
    checks: asNode.filter((call) => / -- test /.test(call)),
    /** The command run as node. */
    setpriv: asNode.filter((call) => !/ -- test /.test(call)),
  }
}

test('as root it gives node the default data folders, changing only what node does not own and following no link, then runs the command as node', needsSh, () => {
  const run = entrypoint()
  assert.equal(run.status, 0, run.out)
  // .runtime/tls on its own as well: DEPLOY.md keeps the certificate on a volume there, which the walk of .runtime does not
  // enter (-xdev), so a key a root server made would stay root's and HTTPS would not start.
  assert.deepEqual(run.walked, ['scans', 'worlds', 'summaries', '.runtime', '.runtime/tls'])
  for (const dir of run.walked) assert.ok(existsSync(join(run.cwd, dir)), `${dir} is made when missing, as the server would`)
  // Each is checked as node once given: a mount may take chown and change nothing.
  assert.deepEqual(run.checks, run.walkedReal.map((dir) => `setpriv --reuid=node --regid=node --init-groups -- test -w ${dir}`))
  for (const call of run.finds) {
    assert.match(call, / -xdev \\?\( ! -user node -o ! -group node \\?\) -exec chown -h node:node \{\} \+$/, call)
  }
  assert.deepEqual(run.setpriv, ['setpriv --reuid=node --regid=node --init-groups -- sh -c echo "command ran: HOME=$HOME USER=$USER"'])
  assert.match(run.out, /command ran: HOME=\/home\/node USER=node/)
  assert.doesNotMatch(run.out, /\[entrypoint\]/, 'a start with nothing wrong logs nothing')
})

test('a data folder a setting moves is the one it gives, as is the folder of PROJECTS_FILE, but never the working folder or /', needsSh, () => {
  const run = entrypoint({
    env: {
      SCANS_DIR: 'data/scans', SESSIONS_DIR: 'data/sessions', PROJECT_MEDIA_DIR: 'data/media', WORLDS_DIR: 'data/worlds',
      SUMMARIES_DIR: 'data/summaries', TLS_DIR: 'keys/tls', WORKER_GROUPS_DIR: 'state/groups', TILE_CACHE_DIR: 'cache/tiles',
      PROJECTS_FILE: 'places/projects.json',
    },
  })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.walked, [
    'data/scans', 'data/sessions', 'data/media', 'data/worlds', 'data/summaries', '.runtime', 'keys/tls', 'state/groups', 'cache/tiles', 'places',
  ])
  for (const projects of ['./projects.json', 'projects.json', 'sub/../projects.json']) {
    assert.ok(!entrypoint({ env: { PROJECTS_FILE: projects } }).walked.includes('.'), `${projects}: the working folder is not given`)
  }
  assert.ok(!entrypoint({ env: { WORLDS_DIR: './.' } }).walked.includes('.'), 'WORLDS_DIR=./. is the working folder too')
  const toRoot = join(SCRATCH, 'to-root')
  symlinkSync('/', toRoot)
  for (const worlds of ['/', '//', toRoot]) {
    const rooted = entrypoint({ env: { WORLDS_DIR: worlds } })
    assert.equal(rooted.status, 0, rooted.out)
    assert.ok(!rooted.walkedReal.includes('/'), `WORLDS_DIR=${worlds} does not hand the whole file system to node`)
  }
})

test('when a folder cannot be given, the server runs as root as before and says why', needsSh, () => {
  const run = entrypoint({ findFails: true })
  assert.equal(run.status, 0, run.out)
  assert.deepEqual(run.setpriv, [], 'no drop to node: it could not write its data')
  assert.match(run.out, /Read-only file system/)
  assert.match(run.out, /\[entrypoint\] the node user could not have every file the server needs \(above\), so the server runs as root, as before this image/)
  assert.match(run.out, /command ran: HOME=\/root USER=root/)
})

test('a certificate of the operator\'s own that node cannot read keeps the server root, as before, so HTTPS still starts', needsSh, () => {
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
    assert.match(closed.out, new RegExp(`\\[entrypoint\\] the node user cannot read ${join(certs, 'key.pem')}, named by TLS_KEY_FILE`))
    assert.match(closed.out, /so the server runs as root, as before this image/)
    assert.match(closed.out, /command ran: HOME=\/root USER=root/)
  } finally {
    chmodSync(join(certs, 'key.pem'), 0o600)
  }
})

test('the key of a second Hub and the compute pool\'s roster and key that node cannot read keep the server root too', needsSh, () => {
  if (process.getuid?.() === 0) return // root reads any file: there is nothing here that it cannot read
  const secrets = join(SCRATCH, 'secrets')
  const pool = join(SCRATCH, 'pool')
  mkdirSync(secrets, { recursive: true })
  mkdirSync(join(pool, 'tls'), { recursive: true })
  writeFileSync(join(secrets, 'scan-inference'), 'key\n', { mode: 0o600 })
  writeFileSync(join(pool, 'pool.json'), '[]\n')
  writeFileSync(join(pool, 'tls', 'peer.key'), 'key\n', { mode: 0o600 })
  const env = { SCAN_BURST_KEY_FILE: join(secrets, 'scan-inference'), SCAN_COMPUTE_DIR: pool }
  const readable = entrypoint({ env })
  assert.match(readable.out, /command ran: HOME=\/home\/node USER=node/, 'readable by node: the server runs as node')
  assert.ok(!readable.walkedReal.some((dir) => dir.startsWith(secrets) || dir.startsWith(pool)), 'neither is given')
  for (const [file, setting] of [[join(secrets, 'scan-inference'), 'SCAN_BURST_KEY_FILE'], [join(pool, 'tls', 'peer.key'), 'SCAN_COMPUTE_DIR']] as const) {
    chmodSync(file, 0o000)
    try {
      const closed = entrypoint({ env })
      assert.equal(closed.status, 0, closed.out)
      assert.ok(closed.out.includes(`[entrypoint] the node user cannot read ${file}, named by ${setting}`), closed.out)
      assert.match(closed.out, /command ran: HOME=\/root USER=root/)
    } finally {
      chmodSync(file, 0o600)
    }
  }
})

test('a data folder that is a link is walked where it leads', needsSh, () => {
  const target = join(SCRATCH, 'scans-on-a-disk')
  const link = join(SCRATCH, 'scans-link')
  mkdirSync(target, { recursive: true })
  symlinkSync(target, link)
  const run = entrypoint({ env: { SCANS_DIR: link } })
  assert.equal(run.status, 0, run.out)
  assert.ok(run.walkedReal.includes(target), `the walk starts at ${target}, not at the link: ${run.walkedReal.join(', ')}`)
  assert.match(run.out, /command ran: HOME=\/home\/node USER=node/)
})

test('a folder node still cannot write once given keeps the server root, as a mount that takes chown and changes nothing would', needsSh, () => {
  if (process.getuid?.() === 0) return // root writes any folder
  const shut = join(SCRATCH, 'scans-shut')
  mkdirSync(shut, { recursive: true })
  chmodSync(shut, 0o555)
  try {
    const run = entrypoint({ env: { SCANS_DIR: shut } })
    assert.equal(run.status, 0, run.out)
    assert.ok(run.out.includes(`[entrypoint] the node user cannot write ${shut}`), run.out)
    assert.deepEqual(run.setpriv, [], 'no drop to node')
    assert.match(run.out, /command ran: HOME=\/root USER=root/)
  } finally {
    chmodSync(shut, 0o755)
  }
})

test('started as another user (docker run --user, a compose user: line) it changes nothing and runs the command', needsSh, () => {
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
  assert.match(server, /^ENTRYPOINT \["\/usr\/bin\/tini", "-s", "--", "\/bin\/sh", "\/app\/scripts\/docker-entrypoint\.sh"\]$/m)
  assert.match(server, /^CMD \["node", "server\/main\.ts"\]$/m)
  assert.match(server, /^WORKDIR \/app$/m, 'the entrypoint reads the default folders from /app, the working folder')
  assert.doesNotMatch(server, /^USER\b/m)
})

test('the server is not the container\'s first process, so a stop ends it at once and its job runs again after a restart', () => {
  // As PID 1 the server ignored the SIGTERM it sends itself once its tools are stopped (stopProcessGroupsOnExit), lived
  // on until Docker killed it 10 s later and recorded the stopped tool's exit (143) as the job's failure in between.
  const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8')
  const stages = dockerfile.split(/^FROM\b.*$/m)
  const server = stages[stages.length - 1] ?? ''
  const entrypoint = /^ENTRYPOINT (\[.*\])$/m.exec(server)?.[1]
  assert.ok(entrypoint, 'the image has no ENTRYPOINT in the shape this test reads')
  const argv = JSON.parse(entrypoint) as string[]
  assert.equal(argv[0], '/usr/bin/tini', 'an init runs first, as PID 1')
  assert.deepEqual(argv.slice(argv.indexOf('--') + 1), ['/bin/sh', '/app/scripts/docker-entrypoint.sh'], 'then the entrypoint, after the init\'s own options')
  const installs = /apt-get install[^\n]*/.exec(server)?.[0] ?? ''
  assert.match(installs, /\btini\b/, 'the init comes from the Debian package installed with ffmpeg and openssl')
  // The entrypoint still ends in exec, so the init's one child is the server itself and the stop reaches it.
  const entry = readFileSync(SCRIPT, 'utf8')
  assert.equal(entry.match(/^\s*exec /gm)?.length, entry.match(/^\s*exec [^\n]*"\$@"/gm)?.length)
  assert.match(entry, /^exec setpriv --reuid=node --regid=node --init-groups -- "\$@"$/m)
})

/** A Places registry with one Place, as an earlier image saved it. */
const REGISTRY = '[{"projectId":"proj-1","name":"Old Barn","createdAt":0,"updatedAt":0,"floors":[]}]\n'

test('Places left in the app folder get a warning that names the worlds folder file the server reads, while the server still runs as node', needsSh, () => {
  // The case that breaks: with WORLDS_DIR off the app's own worlds folder the server goes on saving into the app folder.
  const worlds = join(SCRATCH, 'worlds-volume')
  for (const [env, kept] of [
    [{ WORLDS_DIR: worlds }, defaultPlacesFile(worlds)],
    [{ WORLDS_DIR: 'data/worlds' }, (cwd: string) => defaultPlacesFile(join(cwd, 'data', 'worlds'))],
  ] as const) {
    const run = entrypoint({ env, before: (cwd) => writeFileSync(join(cwd, 'projects.json'), REGISTRY) })
    const legacy = join(run.cwd, 'projects.json')
    const where = typeof kept === 'string' ? kept : kept(run.cwd)
    assert.equal(run.status, 0, run.out)
    assert.ok(
      run.out.includes(`[entrypoint] WARNING: ${legacy} holds Places in the app folder, which no volume keeps and the node user cannot write.` +
        ` Move it into the worlds volume as ${where}, as docs/operations/DEPLOY.md shows, then restart. Or set PROJECTS_FILE`),
      `${JSON.stringify(env)}: ${run.out}`,
    )
    // A warning, not a reason to stay root: the app folder and the file stay root's. Nothing else is wrong.
    assert.ok(!run.walked.includes('.'), 'the app folder is not given')
    assert.equal(run.setpriv.length, 1, run.out)
    assert.match(run.out, /command ran: HOME=\/home\/node USER=node/)
    assert.doesNotMatch(run.out, /runs as root/)
  }
  // A link the owner put there is read and saved over in the app folder all the same, the app's own worlds folder or not:
  // the server never moves a link.
  for (const env of [{ WORLDS_DIR: worlds }, {}]) {
    const linked = entrypoint({
      env,
      before: (cwd) => {
        writeFileSync(join(cwd, 'kept-by-me.json'), REGISTRY)
        symlinkSync(join(cwd, 'kept-by-me.json'), join(cwd, 'projects.json'))
      },
    })
    assert.ok(linked.out.includes(`[entrypoint] WARNING: ${join(linked.cwd, 'projects.json')} holds Places in the app folder`), linked.out)
  }
})

test('Places left in the app folder of an install whose worlds folder is the app\'s own get no word from the entrypoint: the server moves them as it starts', needsSh, async () => {
  for (const worldsDir of [undefined, './worlds/', 'worlds', 'sub/../worlds']) {
    let app = ''
    const run = entrypoint({
      env: worldsDir === undefined ? {} : { WORLDS_DIR: worldsDir },
      before: (cwd) => {
        app = cwd
        writeFileSync(join(cwd, 'projects.json'), REGISTRY)
      },
    })
    assert.equal(run.status, 0, run.out)
    assert.doesNotMatch(run.out, /\[entrypoint\]/, `${String(worldsDir)}: ${run.out}`)
    assert.match(run.out, /command ran: HOME=\/home\/node USER=node/)
    // The server, started there, takes the file into the worlds folder, which is why there is nothing to tell the operator.
    const places = await resolvePlacesFile({ configured: undefined, worldsDir: join(app, 'worlds'), appDir: app })
    assert.equal(places.path, defaultPlacesFile(join(app, 'worlds')))
    assert.equal(readFileSync(places.path, 'utf8'), REGISTRY)
  }
})

test('Places left in the app folder once the worlds folder has its own are named as not read, never as a file to move over them', needsSh, () => {
  const run = entrypoint({
    before: (cwd) => {
      mkdirSync(join(cwd, 'worlds', 'places'), { recursive: true })
      writeFileSync(defaultPlacesFile(join(cwd, 'worlds')), REGISTRY)
      writeFileSync(join(cwd, 'projects.json'), REGISTRY)
    },
  })
  const legacy = join(run.cwd, 'projects.json')
  assert.equal(run.status, 0, run.out)
  assert.ok(
    run.out.includes(`[entrypoint] ${legacy} is not read: the server keeps the Places in ${defaultPlacesFile(join(run.cwd, 'worlds'))}.` +
      ` If ${legacy} holds Places that file lacks, add them there. Then remove it (docker exec <container> rm ${legacy})`),
    run.out,
  )
  assert.doesNotMatch(run.out, /WARNING|Move it/, 'moving it there would replace the Places saved since')
  assert.match(run.out, /command ran: HOME=\/home\/node USER=node/)
})

test('with PROJECTS_FILE set, a projects.json in the app folder is no Places file of the server\'s and goes unmentioned', needsSh, () => {
  for (const projects of ['places/projects.json', '/srv/places/projects.json']) {
    const run = entrypoint({ env: { PROJECTS_FILE: projects }, before: (cwd) => writeFileSync(join(cwd, 'projects.json'), REGISTRY) })
    assert.equal(run.status, 0, run.out)
    assert.doesNotMatch(run.out, /projects\.json/, `${projects}: ${run.out}`)
  }
})

test('the documented docker run keeps every folder of data the server writes on a volume, summaries included', () => {
  // DEPLOY.md's run kept scans, worlds and the certificate. The walk summaries went with the container when it was replaced.
  const deploy = readFileSync(join(ROOT, 'docs', 'operations', 'DEPLOY.md'), 'utf8')
  const run = /```bash\n(docker run -p 8000:8000 -p 8443:8443[\s\S]*?)```/.exec(deploy)?.[1]
  assert.ok(run, 'DEPLOY.md no longer has the HTTPS docker run in the shape this test reads')
  const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8')
  const persist = /^# Persist scans[\s\S]*?^#\s+docker run ([^\n]*)$/m.exec(dockerfile)?.[1]
  assert.ok(persist, 'the Dockerfile no longer says which folders to keep in the shape this test reads')
  for (const folder of ['/app/scans', '/app/worlds', '/app/summaries']) {
    assert.match(run, new RegExp(`-v cscan-[a-z]+:${folder}\\b`), `DEPLOY.md keeps ${folder}`)
    assert.match(persist, new RegExp(`-v [a-z]+:${folder}\\b`), `the Dockerfile names ${folder}`)
  }
})

test('DEPLOY.md copies Places from an earlier image into the worlds volume, where the server reads them, not into the app folder', () => {
  const deploy = readFileSync(join(ROOT, 'docs', 'operations', 'DEPLOY.md'), 'utf8')
  const step = /\*\*Coming from an image that kept Places in the app folder\.\*\*[\s\S]*?```bash\n([\s\S]*?)```/.exec(deploy)?.[1]
  assert.ok(step, 'DEPLOY.md no longer has the Places upgrade step in the shape this test reads')
  assert.match(deploy, / -v cscan-worlds:\/app\/worlds\b/, 'the documented run keeps the worlds folder at /app/worlds')
  assert.equal(step, [
    'mkdir places',
    'docker cp <old container>:/app/projects.json places/projects.json',
    'docker cp places <new container>:/app/worlds/   # after starting the new container',
    'docker restart <new container>',
    '',
  ].join('\n'))
  // Copied as the folder holding it, the file lands where the server reads it with WORLDS_DIR unset.
  assert.equal(`/app/worlds/places/projects.json`, defaultPlacesFile('/app/worlds'))
  assert.doesNotMatch(step, /<new container>:\/app\/projects\.json/)
})
