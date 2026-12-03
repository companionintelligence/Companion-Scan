/**
 * What the scanner does when its page goes, and when the page comes back.
 *
 * `pagehide` is the one teardown event that fires reliably on iOS Safari (beforeunload does not), and it fires however the
 * page goes: End scan's reload, a link, the back button, a closed tab. Each step runs in its own try: a teardown is
 * best-effort, so one failing resource must not skip the ones after it (finalizing the keyframe session matters most). A
 * step cannot wait for anything: what it leaves to a later task may never run.
 *
 * The AR session is one of the steps (src/main.ts). In the native shells ARKit and ARCore run in the app, outside the page,
 * and before it was a step a scanner left by a link or a reload kept the session, the camera and a Place's map autosave
 * running, and the geo view and the on-phone splat solve, which need ARKit to themselves, refused to open until the app
 * was killed. Both plugins also end their session themselves when the web view loads another page: Capacitor's reset of the
 * bridge calls their removeAllListeners() (ScanARPlugin.swift, ScanARPlugin.java), so a page whose last step never runs
 * still lets go of the camera. In the web runtimes this step is all that ends the session.
 *
 * A page the browser keeps in its back/forward cache is frozen after `pagehide` instead of unloaded, and can be shown again
 * (`pageshow` with `persisted`) with its scan torn down by this teardown and, in a shell, its plugin listeners gone with
 * the bridge's reset. Nothing in it can resume, so `restored` runs, and the scanner starts again from a reload.
 *
 * Structural parameters, so a test can pass fakes and this file imports nothing.
 */

/** One step of the teardown: the name it is logged under if it throws, and the work. */
export type TeardownStep = readonly [name: string, run: () => void]

export interface PageLifecycleTarget {
  addEventListener(type: 'pagehide', listener: () => void): void
  addEventListener(type: 'pageshow', listener: (event: { readonly persisted: boolean }) => void): void
}

/** Runs every step, in order, each in its own try. A step that throws is logged as `[teardown] <name>`, and the next runs. */
export function runTeardown(
  steps: readonly TeardownStep[],
  warn: (message: string, error: unknown) => void = (message, error) => console.warn(message, error),
): void {
  for (const [name, run] of steps) {
    try {
      run()
    } catch (e) {
      warn(`[teardown] ${name}`, e)
    }
  }
}

/** Runs the teardown on `pagehide`, and `restored` when the page is shown again from the back/forward cache. */
export function armScanTeardown(target: PageLifecycleTarget, steps: readonly TeardownStep[], restored: () => void): void {
  target.addEventListener('pagehide', () => runTeardown(steps))
  target.addEventListener('pageshow', (event) => {
    if (event.persisted) restored()
  })
}
