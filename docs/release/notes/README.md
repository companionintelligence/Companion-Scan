# Release notes

Write a version's notes here and commit them before you start the release. The first job of [release.yml](../../../.github/workflows/release.yml) stops within a minute when a file it needs is missing, empty or still has a placeholder such as TODO. Nothing has been built by then. [release-plan.mjs](../../../scripts/release/release-plan.mjs) does the checking. You can run it first:

```sh
node scripts/release/release-plan.mjs --tag v0.2.9
```

| File | When | Where it goes | Limit |
| --- | --- | --- | --- |
| `<version>.md` | every release | the GitHub Release, under "What's new", above the downloads from [the notes template](../../../.github/native-release-notes.md); also the text for the Discord post | none |
| `<version>.play.txt` | when the Android app ships | Google Play's "What's new" for the internal testing release and later production | 500 characters |
| `<version>.app-store.txt` | when the iOS app ships | the App Store's "What's New", pasted in App Store Connect when the build goes to review | 4,000 characters |

Whether a phone app ships is decided by the run's `android` and `ios` switches. With `auto`, the plan prints which file made it ship.

## What to write

- Say what changed for someone using Scan, in plain words. Name the screen or the action ("the rescan guide keeps one spot marked"), not the file or the ticket.
- Say what was tried and on which device: "AR capture was tried on one phone, a Galaxy Z Fold7". If something wasn't tried anywhere, say so. The template's "Before you install" section already says this about AR capture for every release, so add only what this version changes.
- Leave out what the person can't see: refactors, test changes, dependency bumps.
- `<version>.md` is Markdown. Use `##` or no heading at all, because the release puts it under its own `## What's new`.
- The two `.txt` files are plain text, with no Markdown, no links and no server addresses. They're held to the same rules as the [store listing drafts](../store-copy.md): no address, test host or the word "draft". Scan always asks for a self-hosted server, never a hosted one.

[0.2.8.md](0.2.8.md) is an example: the 0.2.8 changes from [the release guide](../README.md), with the store text from [store-copy.json](../store-copy.json).
