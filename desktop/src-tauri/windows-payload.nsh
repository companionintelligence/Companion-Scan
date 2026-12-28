; Compile-time only. NSIS generates the uninstaller inside makensis. Hand it
; to the same isolated job as the editor, then embed that job's exact bytes.
!if "$%SCAN_NSIS_PHASE%" == "capture"
  !uninstfinalize 'copy /b /y "%1" "$%GITHUB_WORKSPACE%\windows-program\uninstall.exe"' = 0
!else if "$%SCAN_NSIS_PHASE%" == "embed"
  !uninstfinalize 'copy /b /y "$%GITHUB_WORKSPACE%\windows-program\uninstall.exe" "%1"' = 0
!else
  !error "Expected capture or embed for the Windows payload"
!endif
