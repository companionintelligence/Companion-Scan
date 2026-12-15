/** All decoding is local. No frame leaves the device, including when the camera or the decoder fails. */
export async function readCamera(video: HTMLVideoElement, stop: AbortSignal, found: (value: string) => void): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
  const release = () => {
    for (const track of stream.getTracks()) track.stop()
    video.srcObject = null
  }
  if (stop.aborted) { release(); return }
  stop.addEventListener('abort', release, { once: true })
  video.srcObject = stream
  const [{ default: decode }] = await Promise.all([import('jsqr'), video.play()])
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Camera preview unavailable')
  while (!stop.aborted) {
    if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
      const size = Math.min(video.videoWidth, video.videoHeight)
      canvas.width = canvas.height = Math.min(720, size)
      context.drawImage(video, (video.videoWidth - size) / 2, (video.videoHeight - size) / 2, size, size, 0, 0, canvas.width, canvas.height)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
      const result = decode(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' })
      if (result) { found(result.data); return }
    }
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}
