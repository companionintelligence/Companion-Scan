# Optional error reports in Scan 0.2.11

Error reports start off. For a configured phone or browser, open Settings and turn on **Share error reports**. The choice belongs to this app installation or browser origin. To stop new reports, turn the switch off there. A different browser, website or installation needs its own choice.

The app reports fixed failure categories to Companion Intelligence through Sentry. An event can include a random ID, time, platform, release and environment. It contains no free-form error text, scan, photo, room map, audio, prompt, login or configured server address. The receiving service sees the network connection. The project should prevent storing IP addresses. Turning reporting off cannot withdraw an event already received. Developer console forwarding to a chosen Scan server is independent.

## Building and checking a release

- Configure the public ingestion DSN as the repository variable `SENTRY_DSN`. The web build reads `VITE_SENTRY_DSN` from its process environment. Quest reads `SENTRY_DSN`. Do not supply an account token. No valid address means no reporting.
- Keep replay, console capture, tracing and automatic SDK crash collection disabled. The editor can use a previously saved preference on the same origin. A viewer opened alone never opts the user in.
- Test a clean profile with a synthetic failure, then repeat after opt-in and after revocation. Expect zero, one, then zero new posts. Check the request body, headers and processed event. Use no customer scans or secrets. Confirm reconnection does not replay old errors.
- Check throttling, an unavailable service, storage denial and cancellation on each target. Verify capture and save still work offline. Check the privacy manifest, store disclosures and [public notice](https://ci.computer/privacy/companion-scan) against the signed artifact before submission.
