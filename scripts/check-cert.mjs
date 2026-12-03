#!/usr/bin/env node
/**
 * check-cert.mjs — fails, before anything is built, when `vite` and `vite preview` would refuse to start for want of
 * an HTTPS certificate fit to serve.
 *
 *   node scripts/check-cert.mjs
 *
 * deploy/systemd/cscan-web.service runs it before its build. `vite preview` will not start while every certificate
 * pair for the host is unfit (all expired, say: vite.config.ts), and the unit's restarts each rebuilt the whole app
 * first, only to be refused again. Refused here, a start costs a second, and after a few of them the unit's start
 * limit leaves it failed until deploy/systemd/cscan-cert.service renews the pair and starts it again.
 *
 * It judges the pairs vite.config.ts reads, the same way (scripts/lib/tailscale-cert.mjs), and prints the line
 * `npm run device:preflight` prints for them. Exit 1 when Vite would refuse, else 0. The host is TAILSCALE_HOSTNAME,
 * then VITE_HOSTNAME, the names vite.config.ts reads first and the unit's env file sets; with neither, nothing is
 * checked here, and Vite, which can also ask the Tailscale CLI, checks as it starts.
 *
 * tests/unit/node/wp-tailscale-cert.test.ts runs it.
 */
import { certificateRow, selectCertificate } from './lib/tailscale-cert.mjs'

const host = process.env.TAILSCALE_HOSTNAME ?? process.env.VITE_HOSTNAME
if (host) {
  const [status, detail] = certificateRow(selectCertificate(host))
  const line = `[check-cert] ${status} https certificate  ${detail}`
  if (status === 'FAIL') {
    console.error(line)
    process.exitCode = 1
  } else {
    console.log(line)
  }
} else {
  console.log('[check-cert] TAILSCALE_HOSTNAME and VITE_HOSTNAME are unset: nothing checked here; Vite checks the certificate as it starts')
}
