/**
 * Save is the last job for a walk. The shutter can still be copying its final photo
 * when Finish is pressed, so don't snapshot the recognition queue until it is idle.
 * The caller freezes new captures before enqueueing. Once drained, the normal scan
 * outbox gets a single immutable export, including the late object labels.
 */
export async function finishAfterPhotos(work: {
  taking(): boolean
  tail(): Promise<void>
  current(): boolean
  cancelled(): boolean
  update(): void
  pause?: () => Promise<void>
}): Promise<'ready' | 'cancelled' | 'changed'> {
  const pause = work.pause ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 250)))
  for (;;) {
    if (work.cancelled()) return 'cancelled'
    if (!work.current()) return 'changed'
    work.update()
    if (work.taking()) {
      await pause()
      continue
    }
    const tail = work.tail()
    let drained = false
    // A slow model must not block the progress display or the return action.
    const done = tail.then(() => { drained = true })
    while (!drained) {
      await Promise.race([done, pause()])
      if (work.cancelled()) return 'cancelled'
      if (!work.current()) return 'changed'
      work.update()
    }
    if (!work.taking() && tail === work.tail()) return 'ready'
  }
}
