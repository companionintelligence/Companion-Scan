# spec/: the formal specifications and their gates

The registry is [`.agent-configs/specs.toml`](../.agent-configs/specs.toml): each entry names its artefacts here and the
`npm run` command that checks it. This page is how to set up the tools those commands need.

| Command | Entry | Needs |
| --- | --- | --- |
| `npm run spec:gimbal` | `gimbal-interlock` | Quint 0.34.0, its Rust evaluator v0.8.0 in `QUINT_HOME` |
| `npm run spec:world` | `world-hand-over` | the same |
| `npm run spec:links` | `place-link-staleness` | the same |
| `node --test tests/unit/node/scanSpec.node.test.ts` | `ble-link-state` | [Node test](../tests/unit/node/scanSpec.node.test.ts), no radio required |
| `npm run spec:sign` | `gimbal-correction-sign` | LemmaScript 0.6.14, Dafny 4.11.0 (`DAFNY`, or `dafny` on PATH) |

`--deep` (Apalache, for every Quint gate) also needs Java 21 and Apalache 0.62.4 in `QUINT_HOME`.

## Choosing a check

Run the commands above at the repository root. Use the registry’s `check` for the relevant entry and record the result with its revision and bounds. Check [the gate tests](../tests/unit/node/spec_gate.test.ts) when changing the tooling. Report unavailable tools and skipped entries separately.

For UI behavior, use [the scanner rehearsals](../docs/product/SCANNER_REHEARSALS.md). A rendered button and a verified state transition answer different questions. For example, check [gimbal controls](../tests/unit/node/gimbal_page_wiring.test.ts) alongside `gimbal-interlock` before changing the stop controls.

## Every platform

1. Node 26 (the repo's `.node-version`), then `npm run spec:install`. It installs Quint and LemmaScript from
   `spec/package-lock.json`, apart from the app's own `node_modules`.
2. Seed `QUINT_HOME` and install Dafny from the archives in CI-Agent-Sync's
   [`integrations/verification/toolchains.yaml`](https://github.com/companionintelligence/CI-Agent-Sync/blob/main/integrations/verification/toolchains.yaml)
   (the `quint` entry's components and the `dafny` entry), and check each one against the sha256 listed there. Quint
   downloads its evaluator and Apalache on first use without checking a checksum, so the gates refuse to run until
   `QUINT_HOME` holds them: the evaluator unpacked into `$QUINT_HOME/rust-evaluator-v0.8.0`, and for `--deep`, Apalache
   into `$QUINT_HOME/apalache-dist-0.62.4`.

## Windows

The four gates run in PowerShell on Windows 11. They start Quint and LemmaScript as the script each package names in
`bin`, under the Node that runs the gate, because `spawnSync` without a shell cannot start the shims npm writes into
`spec/node_modules/.bin` (`tests/unit/node/spec_gate.test.ts`). `--deep` has not been tried on Windows.

The two Windows archives, as `toolchains.yaml` lists them:

| Archive | Release | Bytes | sha256 |
| --- | --- | --- | --- |
| `quint_evaluator-x86_64-pc-windows-msvc.zip` | [quint evaluator/v0.8.0](https://github.com/quint-co/quint/releases/tag/evaluator/v0.8.0) | 885,344 | `fc15ed5776f1e3f140e3e6fa647d5ca9b017c62dce7a8435db709b192e3b1111` |
| `dafny-4.11.0-x64-windows-2022.zip` | [dafny v4.11.0](https://github.com/dafny-lang/dafny/releases/tag/v4.11.0) | 66,173,183 | `3653f05a111ca21e234709ea7b25ce96083fd6c6f10484256ba54110dbc0654d` |

```powershell
# A tool cache outside the repository, one folder per version. Any location works.
$tools = "$env:LOCALAPPDATA\spec-tools"
$env:QUINT_HOME = "$tools\quint-0.34.0"

# Download an archive and keep it only if its sha256 is the one toolchains.yaml lists.
function Get-CheckedArchive([string] $url, [string] $sha256) {
  $ProgressPreference = 'SilentlyContinue'  # Windows PowerShell 5.1 downloads slowly while it draws progress
  New-Item -ItemType Directory -Force "$tools\downloads" | Out-Null
  $zip = "$tools\downloads\$(($url -split '/')[-1])"
  Invoke-WebRequest $url -OutFile $zip
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $sha256) { Remove-Item $zip; throw "sha256 mismatch: $zip" }
  $zip
}

# The Quint Rust evaluator: quint_evaluator.exe lands directly in rust-evaluator-v0.8.0.
$zip = Get-CheckedArchive 'https://github.com/quint-co/quint/releases/download/evaluator/v0.8.0/quint_evaluator-x86_64-pc-windows-msvc.zip' 'fc15ed5776f1e3f140e3e6fa647d5ca9b017c62dce7a8435db709b192e3b1111'
Expand-Archive $zip "$env:QUINT_HOME\rust-evaluator-v0.8.0"

# Dafny 4.11.0. The zip is self-contained (.NET 8 and Z3 bundled) and unpacks into a dafny folder.
$zip = Get-CheckedArchive 'https://github.com/dafny-lang/dafny/releases/download/v4.11.0/dafny-4.11.0-x64-windows-2022.zip' '3653f05a111ca21e234709ea7b25ce96083fd6c6f10484256ba54110dbc0654d'
Expand-Archive $zip "$tools\dafny-4.11.0"
$env:DAFNY = "$tools\dafny-4.11.0\dafny\Dafny.exe"

# For new shells as well.
[Environment]::SetEnvironmentVariable('QUINT_HOME', $env:QUINT_HOME, 'User')
[Environment]::SetEnvironmentVariable('DAFNY', $env:DAFNY, 'User')
```

Then, from the repository root:

```powershell
npm run spec:install
npm run spec:gimbal
npm run spec:world
npm run spec:links
npm run spec:sign
```

### Line endings

Git for Windows converts line endings on checkout by default (`core.autocrlf=true`). LemmaScript writes its proofs
with LF and compares them with the committed ones byte for byte, so `.gitattributes` keeps `spec/lemmascript` LF on
every checkout. A clone made before that rule still holds CRLF copies, and `spec:sign` stops at "the proved files and
their proofs have LF line endings". With no uncommitted changes in that folder, check its files out again from the
repository root:

```powershell
git ls-files spec/lemmascript | ForEach-Object { Remove-Item $_ }
git checkout -- spec/lemmascript
```
