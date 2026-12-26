$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Hosted runner required' }
$msi = $env:KIND -eq 'msi'
$mask = if ($msi) { '*.msi' } else { '*-setup.exe' }
$packages = @(Get-ChildItem packages -File -Recurse -Filter $mask)
if ($packages.Count -ne 1) { throw "Expected one $mask" }
$file = $packages[0].FullName
Get-FileHash $file
if ($env:SIGNED -eq 'true' -and (Get-AuthenticodeSignature $file).Status -ne 'Valid') {
  throw 'Installer signature invalid'
}
$dest = Join-Path $env:RUNNER_TEMP 'ScanInstalled'
function Invoke-Installer($filePath, $arguments) {
  $job = Start-Process -FilePath $filePath -ArgumentList $arguments -PassThru -Wait
  if ($job.ExitCode -ne 0) { throw "Installer exit $($job.ExitCode)" }
}
if ($msi) {
  Invoke-Installer msiexec.exe "/i `"$file`" /qn /norestart INSTALLDIR=`"$dest`""
} else {
  Invoke-Installer $file "/S /D=$dest"
}
$exe = Join-Path $dest 'companion-scan-desktop.exe'
try {
  if ($env:SCAN_EXPECTED_PAYLOAD) {
    $expected = @('companion-scan-desktop.exe')
    if (-not $msi) { $expected += 'uninstall.exe' }
    foreach ($name in $expected) {
      $source = Join-Path $env:SCAN_EXPECTED_PAYLOAD $name
      $installed = Join-Path $dest $name
      if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $installed).Hash) {
        throw "Installer changed the bytes of $name"
      }
      Write-Output "Verified installed bytes of $name"
    }
  }
  if ($env:SIGNED -eq 'true') {
    $payload = @(Get-ChildItem -LiteralPath $dest -Recurse -File | Where-Object { $_.Extension -in '.dll', '.exe', '.sys', '.ocx' })
    if ($payload.FullName -notcontains $exe) { throw 'Installed program is missing' }
    foreach ($component in $payload) {
      $signature = Get-AuthenticodeSignature -LiteralPath $component.FullName
      if ($signature.Status -ne 'Valid') { throw "Untrusted installed program $($component.Name)" }
    }
  }
  $version = (Get-Content desktop/package.json -Raw | ConvertFrom-Json).version
  if (-not (Get-Item $exe).VersionInfo.ProductVersion.StartsWith($version)) { throw 'Wrong installed version' }
  if (-not (Test-Path (Join-Path $dest 'web/viewer.html'))) { throw 'Missing editor' }
  $app = Start-Process $exe -PassThru
  try {
    for ($n=0; $n -lt 60; $n++) {
      Start-Sleep -Milliseconds 500
      $app.Refresh()
      if ($app.HasExited) { throw 'Early exit' }
      if ($app.MainWindowHandle -ne 0 -and $app.Responding) { break }
    }
    if ($n -ge 60) { throw 'Editor window did not respond' }
    Write-Output $app.MainWindowTitle
  } finally {
    if (-not $app.HasExited) {
      [void]$app.CloseMainWindow()
      if (-not $app.WaitForExit(5000)) { $app.Kill(); $app.WaitForExit() }
    }
  }
} finally {
  if ($msi) { Invoke-Installer msiexec.exe "/x `"$file`" /qn /norestart" }
  else { Invoke-Installer (Join-Path $dest 'uninstall.exe') '/S' }
}
if (Test-Path $exe) { throw 'Uninstall left the binary behind' }
