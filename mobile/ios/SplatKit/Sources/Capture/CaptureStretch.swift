// SPDX-License-Identifier: Apache-2.0
// Added by Companion Scan (see mobile/ios/SplatKit/VENDORED.md). Not part of upstream Splatelier.
//
// What still belongs to a capture once ARKit has lost the camera. A splat is made from frames that share one world
// frame. After an interruption (a call, the lock button, another app) ARKit tries for a few seconds to find its place
// again and then starts over in a new world frame, and nothing says how the two lie to each other. So an interruption
// ends the capture: no later frame is taken, and the anchors of the frames it has stay where they were. A session that
// fails ends it the same way.

public struct CaptureStretch: Sendable {
    /// A new frame may be kept.
    public private(set) var takesFrames = false
    /// ARKit may still correct or remove the anchors of the kept frames.
    public private(set) var takesAnchors = false
    /// ARKit ended the capture before the person did.
    public private(set) var cutShort = false

    public init() {}

    public mutating func start() {
        takesFrames = true
        takesAnchors = true
        cutShort = false
    }

    /// The person stopped. ARKit's last corrections of the anchors are still taken.
    public mutating func stop() {
        takesFrames = false
    }

    /// ARKit lost the camera, or its session failed.
    public mutating func interrupt() {
        if takesFrames { cutShort = true }
        takesFrames = false
        takesAnchors = false
    }
}
