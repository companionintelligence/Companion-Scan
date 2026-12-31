/**
 * Depth in streamed keyframes is opt-in and off by default: it changes what leaves the device, so whether an app other people
 * use sends it is the owner's call (docs/operations/PRIVACY.md). A build made with `VITE_ENABLE_KEYFRAME_DEPTH=true` turns it
 * on: the native runtime then starts its session with depth where the device reports it, and the keyframe streamer asks for
 * depth with each frame and sends it. This is the default of both (`NativeARProviderOptions.depth`,
 * `KeyframeStreamerOptions.depth`). The consent words of such a build say so, and everyone is asked again
 * (./keyframe-consent.ts).
 */
export const KEYFRAME_DEPTH_ENABLED =
  import.meta.env?.VITE_ENABLE_KEYFRAME_DEPTH === 'true'

/**
 * Whether a session is to have depth. Asked for by name, wherever there is any. By the build's default, on an iPhone or iPad
 * alone: where ARCore's grid lies on the picture is not known (`registration: 'unverified'`), so the server can place none of
 * it, and nothing is sent that is of no use.
 */
export function keyframeDepthWanted(
  asked: boolean | undefined,
  engine: string | undefined,
  enabled: boolean = KEYFRAME_DEPTH_ENABLED,
): boolean {
  return asked ?? (enabled && engine !== 'arcore')
}
