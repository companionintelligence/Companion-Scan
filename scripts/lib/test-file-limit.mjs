/**
 * Preloaded by scripts/run-tests.mjs: fails a test file that has not ended within the time of --test-timeout. Node holds
 * each test to that time, but waits without end for a file that left a server or a child process running. An endless loop
 * is not stopped, because the timer never gets its turn. A child process that holds the test's output is waited for.
 */
const limit = Number(process.execArgv.find((arg) => arg.startsWith('--test-timeout='))?.split('=')[1])
// The run that starts the files is preloaded as well. It has no limit.
if (limit && !process.execArgv.includes('--test')) {
  setTimeout(() => {
    process.stderr.write(`[run-tests] This file has not ended after ${limit / 1000} s. A server, a child process or a timer of its tests still runs.\n`,
      () => process.exit(1))
  }, limit).unref()
}
