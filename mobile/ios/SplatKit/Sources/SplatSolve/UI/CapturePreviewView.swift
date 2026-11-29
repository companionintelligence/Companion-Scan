// SPDX-License-Identifier: Apache-2.0
// Adapted for Companion Scan from Splatelier's App/Splatelier/ARCaptureView.swift (Copyright 2026 Splatelier
// contributors): the live coverage preview during capture. A translucent white is laid over the camera and the
// live multi-view stereo surfels are drawn on it in their colours, so what is captured fills in, sharper where
// the camera came closer. Only upstream's surfel path is kept (the flow always captures with live MVS).

#if os(iOS)

import ARKit
import Capture
import SceneKit
import SwiftUI

struct CapturePreviewView: UIViewRepresentable {
    let captureSession: ARKitCaptureSession
    let onFailure: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(captureSession: captureSession, onFailure: onFailure)
    }

    func makeUIView(context: Context) -> ARSCNView {
        let view = ARSCNView(frame: .zero)
        view.scene = SCNScene()
        view.rendersContinuously = true
        view.automaticallyUpdatesLighting = true
        view.isAccessibilityElement = true
        view.accessibilityLabel = "Camera. Captured areas fill in with colour."
        // The capture session runs the ARSession and is its delegate; this view only draws it.
        if let session = captureSession.arSession { view.session = session }
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ uiView: ARSCNView, context: Context) {}

    static func dismantleUIView(_ uiView: ARSCNView, coordinator: Coordinator) {
        // ARKitCaptureSession owns the session, so only the drawing is detached.
        uiView.delegate = nil
    }

    final class Coordinator: NSObject, ARSCNViewDelegate {
        private let captureSession: ARKitCaptureSession
        private let onFailure: (String) -> Void
        private let washNode = CaptureSurfelRenderer.makeWashNode(opacity: 0.6)
        /// Created on the first update, on the render thread (it needs SceneKit's Metal device).
        private var surfelRenderer: CaptureSurfelRenderer?
        private var lastRevision = -1
        private var lastUpdate: TimeInterval = 0
        private var lastBuildEye = SIMD3<Float>(repeating: .infinity)

        /// Splats are sorted from the camera position when packed, so they are repacked once it moves this far (m).
        private static let resortDistance: Float = 0.1
        private static let updateInterval: TimeInterval = 0.15

        init(captureSession: ARKitCaptureSession, onFailure: @escaping (String) -> Void) {
            self.captureSession = captureSession
            self.onFailure = onFailure
        }

        func renderer(_ renderer: SCNSceneRenderer, updateAtTime time: TimeInterval) {
            if washNode.parent == nil, let pointOfView = renderer.pointOfView { pointOfView.addChildNode(washNode) }
            if surfelRenderer == nil, let device = renderer.device { surfelRenderer = CaptureSurfelRenderer(device: device) }
            guard let surfelRenderer, !surfelRenderer.isUpdating, time - lastUpdate > Self.updateInterval,
                  let eye = renderer.pointOfView?.simdWorldPosition else { return }
            let revision = captureSession.liveSurfelRevision
            guard revision != lastRevision || simd_distance(eye, lastBuildEye) > Self.resortDistance else { return }
            lastUpdate = time
            lastRevision = revision
            lastBuildEye = eye
            surfelRenderer.update(captureSession.liveSurfels, eye: eye)
        }

        func renderer(_ renderer: SCNSceneRenderer, didRenderScene scene: SCNScene, atTime time: TimeInterval) {
            surfelRenderer?.draw(in: renderer)
        }

        func session(_ session: ARSession, didFailWithError error: Error) {
            let message = error.localizedDescription
            DispatchQueue.main.async { self.onFailure(message) }
        }
    }
}

#endif
