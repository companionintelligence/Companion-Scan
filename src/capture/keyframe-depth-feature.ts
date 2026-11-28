/**
 * Depth in streamed keyframes is opt-in and off by default: it changes what leaves the device, and the camera-frame
 * consent words (src/capture/keyframe-consent.ts) do not mention depth, so turning it on for other people is the owner's
 * call (docs/operations/PRIVACY.md). A build made with `VITE_ENABLE_KEYFRAME_DEPTH=true` turns it on: the native runtime
 * then starts its session with depth where the device reports it, and the keyframe streamer asks for depth with each
 * frame and sends it. This is the default of both (`NativeARProviderOptions.depth`, `KeyframeStreamerOptions.depth`).
 */
export const KEYFRAME_DEPTH_ENABLED =
  import.meta.env?.VITE_ENABLE_KEYFRAME_DEPTH === 'true'
