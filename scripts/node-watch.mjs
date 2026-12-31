#!/usr/bin/env node
/**
 * `node --watch`, for `npm run server`: starts the program again when one of its files changes.
 *
 *   node scripts/node-watch.mjs --env-file-if-exists=.env server/main.ts
 *
 * On macOS and Linux it is `node --watch`. On Windows that also starts the program again when a file is only read: Windows
 * reports a new last-access time as it reports an edit, and a virus scanner or the program's own start sets one. The API
 * server then went down several times in the first seconds after `npm start`, with nothing edited. So on Windows this
 * script looks at the modification times itself, of the files the program says it loaded and of its env file.
 */
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInPlace } from './lib/programs.mjs'

/** How often to look, in milliseconds. */
const LOOK_EVERY = 500

const args = process.argv.slice(2)
if (process.platform === 'win32') watchByModificationTime()
else runInPlace(process.execPath, ['--watch', ...args])

function watchByModificationTime() {
  /** Each file that matters, and when it was last written: 0 while it is not there. */
  const files = new Map()
  const writtenAt = (file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0
  const watch = (file) => { if (!files.has(file)) files.set(file, writtenAt(file)) }
  const say = (text) => console.log(`[node-watch] ${text}`)

  let child = null
  let starting = false
  let stopping = false
  const start = () => {
    starting = false
    child = spawn(process.execPath, ['--import', new URL('./lib/report-loaded.mjs', import.meta.url).href, ...args],
      { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] })
    child.on('message', (message) => { if (message?.loaded) watch(fileURLToPath(message.loaded)) })
    child.on('exit', (code) => {
      child = null
      if (stopping) process.exit(code ?? 1)
      if (starting) start()
      else say(`The program ended (exit code ${code}). It starts again when one of its files changes.`)
    })
  }

  let changed = ''
  setInterval(() => {
    let news = ''
    for (const [file, before] of files) {
      const now = writtenAt(file)
      if (now !== before) { files.set(file, now); news = file }
    }
    if (news) { changed = news; return }
    if (!changed) return
    // Nothing more was written since the last look, so whatever was being saved is there in full.
    say(`${relative('', changed)} changed. Starting again.`)
    changed = ''
    if (child) { starting = true; child.kill() } else start()
  }, LOOK_EVERY)

  // Ctrl-C reaches the program as well, and this script ends when it has.
  process.on('SIGINT', () => { stopping = true; if (!child) process.exit(130) })

  for (const arg of args) {
    const envFile = /^--env-file(?:-if-exists)?=(.+)$/.exec(arg)?.[1]
    if (envFile) watch(envFile)
  }
  start()
}
