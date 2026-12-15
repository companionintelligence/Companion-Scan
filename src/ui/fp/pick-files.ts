/**
 * The phone's file picker, opened from a tap: resolves with the files chosen, or an empty list when the picker was
 * closed with none (its `cancel` event). Each pick makes its own input, so no page waits on another's (0014: the old
 * shared `#upload-video-input` let a cancelled pick swallow the next one's files).
 */
export function pickFiles(doc: Document, accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = doc.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.hidden = true
    let done = false
    const finish = (files: File[]): void => {
      if (done) return
      done = true
      input.remove()
      resolve(files)
    }
    input.addEventListener('change', () => finish([...(input.files ?? [])]))
    input.addEventListener('cancel', () => finish([]))
    doc.body.append(input)
    input.click()
  })
}
