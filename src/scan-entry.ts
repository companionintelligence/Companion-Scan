// Keep this dispatch before either dependency tree. Importing main starts a
// real scanner session, including the writer lock, sign-in and upload queue.
if (document.documentElement.classList.contains('scan-simulation')) {
  document.body.classList.remove('page-scan')
  document.body.replaceChildren()
  void import('./simulation/scan').then(({ startScanSimulation }) => startScanSimulation()).catch(error => {
    console.error('[simulation]', error)
    const message = document.createElement('p')
    message.setAttribute('role', 'alert')
    message.textContent = 'Could not open the simulation. Reload to try again.'
    const exit = document.createElement('a')
    exit.href = location.pathname
    exit.textContent = 'Back to Scan'
    document.body.replaceChildren(message, exit)
  })
} else {
  void import('./main')
}
