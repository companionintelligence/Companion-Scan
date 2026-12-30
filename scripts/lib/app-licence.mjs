/**
 * Companion Scan's own licence, LICENSE, at /LICENSE.txt in every web build and on the dev server, where Legal notices
 * reads it (LICENSE_FILE, src/ui/legal-notices.ts). The phone and desktop apps' bundles get the same file again from
 * scripts/native/build-web.mjs (NOTICE_FILES). The Docker image's web stage copies LICENSE in for this plugin.
 */
import { copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The name the licence is served under, at the root of the site. */
export const LICENSE_TXT = 'LICENSE.txt'

/** A Vite plugin: writes `<root>/LICENSE` into the build's output as LICENSE.txt and serves it on the dev server. */
export function appLicence(root = process.cwd()) {
  const source = join(root, 'LICENSE')
  return {
    name: 'app-licence',
    configureServer(server) {
      server.middlewares.use(`/${LICENSE_TXT}`, (_request, response) => {
        response.setHeader('Content-Type', 'text/plain; charset=utf-8')
        response.end(readFileSync(source))
      })
    },
    writeBundle(output) {
      if (output.dir) copyFileSync(source, join(output.dir, LICENSE_TXT))
    },
  }
}
