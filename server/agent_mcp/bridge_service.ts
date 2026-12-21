/** Optional Linux service mode. Control traffic never shares the public HTTP listener. */
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createServer, createConnection } from 'node:net'
import { isAbsolute, join } from 'node:path'

export function serviceFiles(home: string) {
  const info = lstatSync(home)
  if (!isAbsolute(home) || !info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077)
    throw new Error('Use a private, owner-only bridge directory')
  const path = join(home, 'sessions.json')
  const socket = join(home, 'control.sock')
  const sessions = {
    load() {
      const stat = lstatSync(path, { throwIfNoEntry: false })
      if (!stat) return undefined
      if (!stat.isFile() || stat.uid !== info.uid || stat.mode & 0o077 || stat.size > 1024 * 1024)
        throw new Error('Unexpected session file')
      return JSON.parse(readFileSync(path, 'utf8')) as unknown
    },
    save(snapshot: unknown) {
      const temp = path + '.' + randomUUID()
      try {
        writeFileSync(temp, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx', flush: true })
        renameSync(temp, path)
      } catch (err) {
        // Do not restore stale authorizations on restart after a failed revocation.
        for (const file of [path, temp]) {
          try {
            unlinkSync(file)
          } catch {
            /* state directory may be unavailable */
          }
        }
        throw err
      }
    },
  }
  function listen(run: (command: string) => string) {
    const old = lstatSync(socket, { throwIfNoEntry: false })
    if (old) {
      if (!old.isSocket() || old.uid !== info.uid) throw new Error('Unexpected control socket')
      unlinkSync(socket)
    }
    return createServer((client) => {
      client.setTimeout(5000, () => client.destroy())
      client.on('error', () => client.destroy())
      let line = ''
      client.on('data', (chunk: Buffer) => {
        line += chunk.toString()
        if (line.length > 64) return client.destroy()
        if (line.includes('\n')) {
          client.pause()
          client.end(run(line.trim()) + '\n')
        }
      })
    }).listen(socket)
  }
  function command(line: string) {
    const client = createConnection(socket, () => client.write(line + '\n'))
    client.pipe(process.stdout)
    client.setTimeout(5000, () => client.destroy(new Error('Control request timed out')))
    client.on('error', () => {
      console.error('Check the Scan bridge service and control directory.')
      process.exitCode = 1
    })
    return client
  }
  return { sessions, listen, command }
}
