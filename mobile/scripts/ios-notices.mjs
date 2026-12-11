#!/usr/bin/env node
/**
 * Puts the iOS app's own third-party notices into its copy of the web build.
 *
 * www/ is one web build for Android and iOS, and its THIRD-PARTY-NOTICES.txt names the Android app's runtime and
 * libraries, with ARCore's terms among them. `cap copy ios` and `cap sync ios` copy www/ into
 * ios/App/App/public and then run this (package.json: capacitor:copy:after, and capacitor:sync:after, because
 * `cap sync` only logs a failed copy hook), with CAPACITOR_PLATFORM_NAME set. It writes over that copy the notices
 * scripts/native/build-web.mjs made for the iOS app. For Android it does nothing.
 */
import { copyFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MOBILE = resolve(dirname(fileURLToPath(import.meta.url)), '..')

if (process.env.CAPACITOR_PLATFORM_NAME === 'ios') {
  // build-web.mjs's IOS_APP_NOTICES, under mobile/.
  const from = join(MOBILE, 'build', 'ios', 'THIRD-PARTY-NOTICES.txt')
  const web = join(MOBILE, 'ios', 'App', 'App', 'public')
  if (!existsSync(from) || !existsSync(web)) {
    console.error(`[ios notices] ${existsSync(from) ? 'ios/App/App/public' : 'build/ios/THIRD-PARTY-NOTICES.txt'} is missing: `
      + 'run npm run build in mobile/ (the web build, then cap sync)')
    process.exit(1)
  }
  copyFileSync(from, join(web, 'THIRD-PARTY-NOTICES.txt'))
  console.log('[ios notices] the iOS app has its own third-party notices')
}
