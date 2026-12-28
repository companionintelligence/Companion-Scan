$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Hosted runner required' }
$release = 'desktop/src-tauri/target/release'
New-Item -ItemType Directory -Force -Path $release | Out-Null
Copy-Item -LiteralPath 'windows-program/companion-scan-desktop.exe' -Destination $release
# Tauri normally rewrites the bundle tag per installer and then restores
# the file. Even comparing the input hash after that would miss the damage.
$env:SCAN_NSIS_PHASE = 'embed'
npm run tauri --prefix desktop -- bundle --bundles nsis,msi --ci --no-binary-patching --config src-tauri/tauri.payload.conf.json
if ($LASTEXITCODE -ne 0) { throw 'Packaging failed' }
if ((Get-FileHash "$release/companion-scan-desktop.exe").Hash -ne (Get-FileHash 'windows-program/companion-scan-desktop.exe').Hash) {
  throw 'Packaging modified the program'
}
