import ARKit
import AVFoundation
import Capacitor
import CoreImage.CIFilterBuiltins
import Foundation
import RealityKit
import UIKit
import simd

/// The ScanAR plugin: ARKit for the Scan iOS shell, the native half of the web app's NativeARProvider
/// (src/ar/native.ts). The web side is the contract; keep the event and method names in step with
/// src/ar/native-bridge.ts.
///
/// What it does:
///   - Runs an ARKit world-tracking session and shows the camera in a RealityKit ARView placed beneath the
///     web view, which is made transparent while the session runs. The view only draws the camera feed: it
///     does not configure the session, which the plugin runs itself.
///   - Fits the whole camera image inside the web view ("contain"), so the overlay the scanner draws
///     covers exactly the camera's frame. The rect comes back from start() in CSS points.
///   - Streams pose and projection (pose events), feature points, and a grid of hit samples, and
///     answers captureFrame() with a JPEG of the frame in portrait orientation, with its lens, its exposure and an
///     estimate of its motion blur. A keyframe asks for the upload's size and quality (`maxLongEdge`,
///     `jpegQuality`), so the picture is resized and encoded here, once.
///   - Locks exposure and white balance a second after tracking turns normal, with the shutter at about 1/250 s and
///     ISO raised to match, and gives both back to auto on stop, on an error and on an interruption. Focus stays
///     automatic. The lock and the blur estimate follow the approach of Splatelier
///     (https://github.com/shuta-ochiai/Splatelier, Apache-2.0, commit 93e26aa); no code of it is copied.
///   - Returns LiDAR depth in metres with captureFrame({ depth: true }) on a device that has it,
///     aligned to the same portrait orientation as the JPEG.
///   - Reports an ARKit interruption (the app in the background, or another app using the camera) as tracking
///     "notAvailable" straight away, so the web side never keeps a stale tracking state.
///   - Saves the world map under a name, and starts a session from the saved map of that name, so scans of one
///     room share coordinates. Maps stay in Application Support and are excluded from backup.
///   - Autosaves a named place's map every minute, when the app goes to the background, when ARKit is interrupted,
///     and on stop. A save needs normal tracking and enough of the room mapped.
///   - Ends the scan session with the page that ran it: stop(), or the web view loading another page or losing its
///     content process (removeAllListeners). The session's events stop at once, and the page removes its listeners
///     only after stop() answers.
///   - Opens the on-device splat solve: guided capture and Gaussian splat training on the phone
///     (ScanARPlugin+SplatSolve.swift, mobile/ios/SplatKit).
///
/// ARKit world space is in metres, gravity-aligned and Y-up. Its yaw is arbitrary, so heading still
/// comes from the editor's calibration.
///
/// Poses are display-oriented. `ARCamera.transform` is "constant with respect to device orientation": its x-axis
/// lies along the long axis of the phone, which is a quarter turn from this portrait app's image. So pose events
/// and captureFrame() send the inverse of `viewMatrix(for: .portrait)`, whose +Y is the top of the portrait JPEG,
/// the same orientation as `projectionMatrix(for: .portrait, …)`. The Android plugin sends ARCore's
/// getDisplayOrientedPose() for the same reason.
///
/// Camera permission: ARKit asks for the camera itself, with NSCameraUsageDescription, the first time the session
/// runs. A refusal arrives as session(_:didFailWithError:) and goes to the web side as the `error` event, which the
/// page reads as a refused camera (src/ar/native.ts, onNativeError). There is no permission step in start().
///
/// Resume: ARKit resumes an interrupted session by itself (sessionInterruptionEnded). Left to its default, it then
/// "spends a few seconds trying to relocalize before restarting your session", and a restart is a new coordinate
/// frame (ARSessionObserver, sessionShouldAttemptRelocalization). A named Place's session asks ARKit to keep
/// relocalizing into the session's own map instead, so the scan stays in the Place's frame; any other session
/// restarts at once, which the page reads as a new epoch either way.
///
/// The mobile-build workflow compiles this file when it is run by hand (workflow_dispatch). It is not a push or
/// pull request check. ARKit behaviour (tracking, interruptions, relocalization, depth, autosave) runs only on a
/// device, so verify it there before relying on it.
@objc(ScanARPlugin)
public class ScanARPlugin: CAPPlugin, CAPBridgedPlugin, ARSessionDelegate {
    public let identifier = "ScanARPlugin"
    public let jsName = "ScanAR"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "captureFrame", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hitTest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveWorldMap", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openGeoView", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeGeoView", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSplatSolve", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeSplatSolve", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listSplats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareSplat", returnType: CAPPluginReturnPromise),
    ]

    /// Event cadence, in seconds. Pose is what the overlay needs each frame; the rest is coarser.
    private let poseInterval: TimeInterval = 1.0 / 30.0
    private let pointsInterval: TimeInterval = 0.2
    private let hitsInterval: TimeInterval = 0.5
    private let planesInterval: TimeInterval = 1.0
    /// The most planes in one event, and the most outline vertices of one, as the Android plugin sends.
    private static let maxPlanes = 100
    private static let maxPlaneVertices = 64
    /// Feature points sent per points event, at most.
    private let pointsPerEvent = 1500
    private let jpegQuality: CGFloat = 0.85
    private let nearM: CGFloat = 0.01
    private let farM: CGFloat = 100

    /// Seconds after tracking turns normal before exposure and white balance lock, so auto exposure has settled.
    private let lockDelay: TimeInterval = 1.0
    /// The shutter a locked camera aims for, in seconds.
    private let lockedShutter: Double = 1.0 / 250.0
    /// How far the metered light may drift from a locked exposure, in EV, and for how long, before auto exposure meters
    /// again. The time keeps a glance at a window from undoing the lock; another room outlasts it.
    private let relockAboveEV: Float = 2.0
    private let relockAfter: TimeInterval = 5.0
    /// A pose older than this before a frame says nothing of how fast the camera was moving then.
    private let motionWindow: TimeInterval = 0.1
    /// The depth assumed for the blur of sideways motion when ARKit has no feature points, in metres.
    private let blurDepthWithoutPoints: Float = 1.0

    private let ciContext = CIContext()
    /// Resizing and encoding run here, off the main queue, where ARKit delivers its frames.
    private let encodeQueue = DispatchQueue(label: "com.companionintelligence.scan.encode", qos: .userInitiated)
    /// The lock waiting for `lockDelay`, if one is.
    private var pendingLock: DispatchWorkItem?
    /// True while exposure or white balance are locked by this plugin.
    private var cameraLocked = false
    private var lastDriftCheckAt: TimeInterval = 0
    /// When the metered light was first seen past `relockAboveEV`, on the frames' clock.
    private var driftSince: TimeInterval?
    /// The last two frames' poses, display-oriented, oldest first. The frames themselves are not kept: ARKit stops
    /// delivering them while they are held.
    private var recentPoses: [(timestamp: TimeInterval, transform: simd_float4x4)] = []
    private var arView: ARView?
    /// The camera rect in the web view's coordinate space, in points.
    private var cameraRect: CGRect = .zero
    private var hitGridSize = 20
    private var depthRequested = false
    /// "loaded", "missing" or "unreadable" when the last start() was given a world map name. Nil when none was.
    private var worldMapState: String?
    /// The world name the running session was started with, as the caller sent it. Nil when none.
    private var currentWorldRequest: String?
    /// The valid world name the running session saves to. Nil when the session does not autosave.
    private var autosaveName: String?
    private var autosaveTimer: Timer?
    private var autosaveObservers: [NSObjectProtocol] = []
    /// True while a save runs, so the timer and the background observer never overlap.
    private var isSavingWorldMap = false
    /// True while the session's events go to the page: from start() until the session begins to end, when endSession
    /// clears it at once, before the map is saved. The page removes its listeners once stop() has answered
    /// (src/ar/native.ts), and Capacitor changes the listener list on its own queue while notifyListeners walks it on the
    /// main queue, with no lock between the two (CAPPlugin.m), so nothing may be sent by then. The flag is the plugin's, not
    /// a session's: the callbacks also check that their session is the running one (ARSessionDelegate, below).
    private var sendsSessionEvents = false
    /// True while a session is being ended: its map is being saved, and then it is torn down.
    private var isEndingSession = false
    /// What waits for the session being ended to be torn down: stop() replies, and the calls afterSessionEnds holds back.
    /// Run in order on the main queue.
    private var afterEnd: [() -> Void] = []
    /// Counts the pages the bridge has let go (removeAllListeners), so a call held back by afterSessionEnds goes ahead only
    /// for the page that made it.
    private var pageGeneration = 0
    private var lastPoseAt: TimeInterval = 0
    private var lastPointsAt: TimeInterval = 0
    private var lastHitsAt: TimeInterval = 0
    private var lastPlanesAt: TimeInterval = 0
    /// Each plane last sent, by id, as a coarse signature: an event goes only when one changed.
    private var sentPlanes: [String: String] = [:]
    private var savedWebViewOpaque = true
    private var savedWebViewBackground: UIColor?
    private var savedScrollBackground: UIColor?
    /// The geo view while it is open (openGeoView). Nil otherwise.
    private var geoView: GeoViewController?
    /// The splat solve while it is open (openSplatSolve). Nil otherwise.
    var splatSolve: UIViewController?
    /// What ARKit is busy with, for ScanARPlugin+SplatSolve.swift: ARKit runs one session at a time.
    var isScanRunning: Bool { arView != nil }
    var isGeoViewOpen: Bool { geoView != nil }

    // MARK: - Capabilities

    @objc func capabilities(_ call: CAPPluginCall) {
        let supported = ARWorldTrackingConfiguration.isSupported
        var result: [String: Any] = [
            "platform": "ios",
            "engine": supported ? "arkit" : "none",
            "supported": supported,
            "depth": ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth),
            "worldMap": supported,
            // captureFrame() resizes and encodes to the size asked for, and says the lens, exposure and motion blur.
            "keyframeJpeg": supported,
            // `planes` events, in the Android plugin's form (NativePlanesEvent, src/ar/native-bridge.ts).
            "planes": supported,
            "splatSolve": supported && ScanARPlugin.canSolveSplats,
        ]
        if !supported {
            result["reason"] = "ARKit world tracking is not available on this device."
        }
        call.resolve(result)
    }

    // MARK: - Geo view

    /// Opens the geo view (GeoViewController.swift): one label per Place at its pin, placed by ARKit geo tracking where
    /// it covers the phone and by GPS and compass elsewhere. A viewer, not a capture path (ADR 0014). It runs its own
    /// ARKit session, so it is refused while this plugin's scan session runs: ARKit runs one session at a time. A scan that
    /// is being ended is waited for instead (afterSessionEnds). The scanner's view, configuration and saved world maps are
    /// never touched.
    @objc func openGeoView(_ call: CAPPluginCall) {
        guard ARWorldTrackingConfiguration.isSupported else {
            call.reject("ARKit world tracking is not available on this device.")
            return
        }
        let places = (call.getArray("places") ?? []).compactMap { ($0 as? JSObject).flatMap(GeoPlace.init) }
        DispatchQueue.main.async {
            self.afterSessionEnds(call) {
                guard self.arView == nil else {
                    call.reject("Stop the scan before opening the geo view: ARKit runs one session at a time.")
                    return
                }
                guard self.geoView == nil else {
                    call.reject("The geo view is already open.")
                    return
                }
                guard self.splatSolve == nil else {
                    call.reject("Close the splat capture before opening the geo view: ARKit runs one session at a time.")
                    return
                }
                guard let presenter = self.bridge?.viewController else {
                    call.reject("The app has no view controller to show the geo view from.")
                    return
                }
                let controller = GeoViewController(places: places) { [weak self] in
                    self?.geoView = nil
                    self?.notifyListeners("geoViewClosed", data: [:])
                }
                controller.modalPresentationStyle = .fullScreen
                self.geoView = controller
                presenter.present(controller, animated: true) {
                    call.resolve(["shown": places.count])
                }
            }
        }
    }

    /// Closes the geo view if it is open. Resolves either way.
    @objc func closeGeoView(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let controller = self.geoView else {
                call.resolve()
                return
            }
            controller.dismiss(animated: true) {
                call.resolve()
            }
        }
    }

    // MARK: - Session

    @objc func start(_ call: CAPPluginCall) {
        guard ARWorldTrackingConfiguration.isSupported else {
            call.reject("ARKit world tracking is not available on this device.")
            return
        }
        let wantDepth = call.getBool("depth") ?? false
        if wantDepth && !ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
            call.reject("This device has no LiDAR depth sensor, so depth capture is unavailable.")
            return
        }
        let hitGrid = call.getInt("hitGrid") ?? 20
        let requestedWorld = call.getString("worldMap")

        DispatchQueue.main.async {
            // A stop still saving the map would tear down the session this start finds: it waits (afterSessionEnds).
            self.afterSessionEnds(call) {
                guard let webView = self.bridge?.webView, let container = webView.superview else {
                    call.reject("The web view is not ready to place the camera behind.")
                    return
                }
                // The geo view runs its own ARKit session, and ARKit runs one at a time (openGeoView refuses the other way).
                guard self.geoView == nil else {
                    call.reject("Close the geo view before starting a scan: ARKit runs one session at a time.")
                    return
                }
                guard self.splatSolve == nil else {
                    call.reject("Close the splat capture before starting a scan: ARKit runs one session at a time.")
                    return
                }
                if self.arView != nil {
                    // The same options answer with the session already running. Different options start it again,
                    // so the reply always describes the session the caller asked for.
                    if self.currentWorldRequest == requestedWorld && self.depthRequested == wantDepth {
                        self.hitGridSize = max(2, min(hitGrid, 40))
                        call.resolve(self.startResult())
                        return
                    }
                    self.tearDown()
                }

                let configuration = ARWorldTrackingConfiguration()
                configuration.planeDetection = [.horizontal, .vertical]
                if wantDepth {
                    configuration.frameSemantics.insert(.sceneDepth)
                }
                // A saved map starts the session in that room's coordinates, so this scan lines up with the earlier one.
                // A name that cannot be a file name has no saved map, so it reports missing and starts without one.
                self.currentWorldRequest = requestedWorld
                self.autosaveName = nil
                self.worldMapState = nil
                if let requested = requestedWorld {
                    if ScanARPlugin.isValidWorldName(requested) {
                        self.autosaveName = requested
                        switch self.loadWorldMap(named: requested) {
                        case .loaded(let map):
                            configuration.initialWorldMap = map
                            self.worldMapState = "loaded"
                        case .missing:
                            self.worldMapState = "missing"
                        case .unreadable:
                            self.worldMapState = "unreadable"
                        }
                    } else {
                        self.worldMapState = "missing"
                    }
                }
                let aspect = self.portraitAspect(of: configuration.videoFormat.imageResolution)
                let webBounds = CGRect(origin: .zero, size: webView.bounds.size)
                let rect = self.containedRect(in: webBounds, aspect: aspect)

                // automaticallyConfigureSession is off, so the view runs no configuration of its own: the session runs the one
                // built above.
                let view = ARView(
                    frame: rect.offsetBy(dx: webView.frame.minX, dy: webView.frame.minY),
                    cameraMode: .ar,
                    automaticallyConfigureSession: false
                )
                view.autoresizingMask = []
                view.session.delegate = self
                container.insertSubview(view, belowSubview: webView)

                // Let the camera show through the web view while AR runs.
                self.savedWebViewOpaque = webView.isOpaque
                self.savedWebViewBackground = webView.backgroundColor
                self.savedScrollBackground = webView.scrollView.backgroundColor
                webView.isOpaque = false
                webView.backgroundColor = .clear
                webView.scrollView.backgroundColor = .clear

                view.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
                self.arView = view
                self.sendsSessionEvents = true
                self.cameraRect = rect
                self.depthRequested = wantDepth
                self.hitGridSize = max(2, min(hitGrid, 40))
                self.lastPoseAt = 0
                self.lastPointsAt = 0
                self.lastHitsAt = 0
                self.lastPlanesAt = 0
                self.sentPlanes = [:]
                self.recentPoses = []
                self.startAutosave()
                call.resolve(self.startResult())
            }
        }
    }

    /// Answers once the session is torn down, and sends none of its events from the moment it is received on the main
    /// queue (endSession).
    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.endSession {
                call.resolve()
            }
        }
    }

    /// Capacitor's reset calls this, with no call, when the web view starts to load another page (a link, a reload, the
    /// back button) and when its content process ends (CapacitorBridge.reset(), WebViewDelegationHandler): the old page's
    /// listeners and pending calls go. Its scan session ends here too. Nothing else would end it: a page that is going
    /// cannot count on its own stop() getting through (src/main.ts asks on pagehide, the last moment it runs), and a
    /// session left running holds the camera, keeps autosaving its map, and keeps the geo view and the splat solve, which
    /// need ARKit to themselves, from opening. A navigation within the page (a hash, pushState) does not reset the
    /// bridge, so it ends nothing. The page may call removeAllListeners() itself, which ends its scan as well; the scanner
    /// never does.
    public override func removeAllListeners(_ call: CAPPluginCall) {
        // Capacitor's own: drops the listeners and answers a call from the page. The reset passes no call, which the
        // Objective-C method messages harmlessly, so it is handed on untouched.
        super.removeAllListeners(call)
        let endForGonePage = {
            self.pageGeneration += 1
            self.endSession {}
        }
        // The reset runs on the main queue. A call from the page comes on the bridge's queue.
        if Thread.isMainThread {
            endForGonePage()
        } else {
            DispatchQueue.main.async(execute: endForGonePage)
        }
    }

    /// Ends the scan session, for stop() and for a page that has gone: its events stop at once, a named Place's map is
    /// saved while the session still runs, and then tearDown() gives the camera back, removes the view and resets the
    /// state, so isScanRunning reads false. `completion` runs once that is done. A call while an end is under way joins it
    /// rather than starting another, and a call with no session only resets the state, so ending twice is harmless. Call on
    /// the main queue; the completion runs on it.
    private func endSession(then completion: @escaping () -> Void) {
        sendsSessionEvents = false
        afterEnd.append(completion)
        guard !isEndingSession else { return }
        guard arView != nil, let name = autosaveName else {
            finishEndingSession()
            return
        }
        isEndingSession = true
        // Keep the session's map before it is paused. The reply waits for the save, so the map is not lost.
        saveCurrentWorldMap(named: name) { _, _ in
            self.finishEndingSession()
        }
    }

    private func finishEndingSession() {
        tearDown()
        isEndingSession = false
        let waiting = afterEnd
        afterEnd = []
        waiting.forEach { $0() }
    }

    /// Runs `work` now, or, while a session is being ended, once it is torn down: until then the old session is in the
    /// way, and a start() in between would be handed it and then lose it to the teardown (the page waits for its own stop
    /// for the same reason, src/ar/native.ts). If the page that made `call` has gone in the meantime, `call` is rejected
    /// instead, so nothing is opened for a page that is not there to close it. Call on the main queue.
    func afterSessionEnds(_ call: CAPPluginCall, _ work: @escaping () -> Void) {
        guard isEndingSession else {
            work()
            return
        }
        let generation = pageGeneration
        afterEnd.append { [weak self] in
            guard let self = self, self.pageGeneration == generation else {
                call.reject("The page that asked for this has gone.")
                return
            }
            self.afterSessionEnds(call, work)
        }
    }

    private func startResult() -> [String: Any] {
        let aspect = cameraRect.height > 0 ? cameraRect.width / cameraRect.height : 1
        var result: [String: Any] = [
            "rect": [
                "x": Double(cameraRect.minX),
                "y": Double(cameraRect.minY),
                "width": Double(cameraRect.width),
                "height": Double(cameraRect.height),
            ],
            "cameraAspect": Double(aspect),
        ]
        if let worldMapState = worldMapState {
            result["worldMap"] = worldMapState
        }
        return result
    }

    private func tearDown() {
        unlockCamera()
        stopAutosave()
        currentWorldRequest = nil
        autosaveName = nil
        worldMapState = nil
        guard let view = arView else { return }
        view.session.pause()
        view.removeFromSuperview()
        arView = nil
        if let webView = bridge?.webView {
            webView.isOpaque = savedWebViewOpaque
            webView.backgroundColor = savedWebViewBackground
            webView.scrollView.backgroundColor = savedScrollBackground
        }
    }

    // MARK: - Frames, hits, depth

    @objc func captureFrame(_ call: CAPPluginCall) {
        let wantDepth = call.getBool("depth") ?? false
        // A keyframe asks for the size and quality it is uploaded at, so the picture is encoded once.
        let maxLongEdge = call.getInt("maxLongEdge")
        let quality = call.getDouble("jpegQuality").map { CGFloat(min(max($0, 0.1), 1)) } ?? jpegQuality
        DispatchQueue.main.async {
            guard let frame = self.arView?.session.currentFrame else {
                call.reject("AR is not running yet. Call start() and wait for tracking.")
                return
            }
            let image = frame.capturedImage
            // The JPEG is the portrait frame, so the camera image's width is the sensor's height.
            let sourceWidth = CVPixelBufferGetHeight(image)
            let sourceHeight = CVPixelBufferGetWidth(image)
            let size = ScanARPlugin.fitted(width: sourceWidth, height: sourceHeight, longEdge: maxLongEdge)
            let lens = self.portraitIntrinsics(of: frame.camera, width: size.width, height: size.height)
            var result: [String: Any] = [
                "timestamp": frame.timestamp,
                "width": size.width,
                "height": size.height,
                "sourceWidth": sourceWidth,
                "sourceHeight": sourceHeight,
                "transform": self.matrixArray(self.displayOrientedTransform(of: frame.camera)),
                "projection": self.matrixArray(self.projection(for: frame.camera)),
                "intrinsics": ["fx": lens.fx, "fy": lens.fy, "cx": lens.cx, "cy": lens.cy],
                "exposure": self.exposure(of: frame.camera),
            ]
            if let blur = self.motionBlurPixels(of: frame, focalPx: lens.fx) {
                result["motionBlurPx"] = blur
            }
            if wantDepth, let depth = frame.sceneDepth, let depthPayload = self.portraitDepth(from: depth.depthMap) {
                result["depth"] = depthPayload
            }
            // Only the pixel buffer goes to the encoder: the frame itself is not held.
            self.encodeQueue.async {
                let jpeg = self.portraitJPEG(from: image, width: size.width, height: size.height, quality: quality)?
                    .base64EncodedString()
                DispatchQueue.main.async {
                    guard let jpeg = jpeg else {
                        call.reject("Could not encode the camera frame.")
                        return
                    }
                    result["jpegBase64"] = jpeg
                    call.resolve(result)
                }
            }
        }
    }

    @objc func hitTest(_ call: CAPPluginCall) {
        let x = CGFloat(call.getDouble("x") ?? 0.5)
        let y = CGFloat(call.getDouble("y") ?? 0.5)
        DispatchQueue.main.async {
            guard let view = self.arView, let camera = view.session.currentFrame?.camera else {
                call.resolve(["hit": false])
                return
            }
            call.resolve(self.sample(atNormalized: x, y, in: view, from: camera))
        }
    }

    // MARK: - World maps

    /// The result of reading a saved map: a map the session can start from, no file under that name, or a file
    /// that does not decode.
    private enum WorldMapLoad {
        case loaded(ARWorldMap)
        case missing
        case unreadable
    }

    /// Saves the running session's world map under `name`, the web app's world id. A later start() with the same
    /// name relocalizes into these coordinates, so scans of one room share a frame.
    @objc func saveWorldMap(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), ScanARPlugin.isValidWorldName(name) else {
            call.reject("A world map name may only use letters, digits, dashes and underscores.")
            return
        }
        DispatchQueue.main.async {
            self.saveCurrentWorldMap(named: name) { error, bytes in
                if let error = error {
                    call.reject(error)
                } else {
                    call.resolve(["name": name, "bytes": bytes])
                }
            }
        }
    }

    /// Archives the running session's map under `name`. The completion gets an error message, or nil and the byte
    /// count. A save needs the camera tracking normally and enough of the room mapped: without that the map does not
    /// match the saved one, so it is refused rather than written over it. Call on the main queue; the completion
    /// runs on the main queue too.
    private func saveCurrentWorldMap(named name: String, completion: @escaping (String?, Int) -> Void) {
        guard let session = arView?.session, let frame = session.currentFrame else {
            completion("AR is not running, so there is no world map to save.", 0)
            return
        }
        guard case .normal = frame.camera.trackingState else {
            completion("The camera is not tracking normally yet, so the room is not saved.", 0)
            return
        }
        switch frame.worldMappingStatus {
        case .mapped, .extending:
            break
        default:
            completion("ARKit has not mapped enough of the room yet.", 0)
            return
        }
        session.getCurrentWorldMap { map, error in
            guard let map = map else {
                let reason = error?.localizedDescription ?? "ARKit returned no map"
                DispatchQueue.main.async {
                    completion("No world map to save: \(reason)", 0)
                }
                return
            }
            // Archive and write off the main queue: a map can be tens of megabytes.
            DispatchQueue.global(qos: .utility).async {
                do {
                    let data = try NSKeyedArchiver.archivedData(withRootObject: map, requiringSecureCoding: true)
                    let url = try ScanARPlugin.worldMapURL(named: name)
                    // Keep one previous generation, so a map a bad session wrote over can be recovered from the copy.
                    let previous = url.appendingPathExtension("previous")
                    if FileManager.default.fileExists(atPath: url.path) {
                        if FileManager.default.fileExists(atPath: previous.path) {
                            try FileManager.default.removeItem(at: previous)
                        }
                        try FileManager.default.copyItem(at: url, to: previous)
                    }
                    try data.write(to: url, options: .atomic)
                    DispatchQueue.main.async {
                        completion(nil, data.count)
                    }
                } catch {
                    DispatchQueue.main.async {
                        completion("Could not save the world map: \(error.localizedDescription)", 0)
                    }
                }
            }
        }
    }

    /// Reads the saved map under `name`, if there is one.
    private func loadWorldMap(named name: String) -> WorldMapLoad {
        guard ScanARPlugin.isValidWorldName(name), let url = try? ScanARPlugin.worldMapURL(named: name) else {
            return .missing
        }
        guard FileManager.default.fileExists(atPath: url.path) else {
            return .missing
        }
        guard let data = try? Data(contentsOf: url) else {
            return .unreadable
        }
        do {
            guard let map = try NSKeyedUnarchiver.unarchivedObject(ofClass: ARWorldMap.self, from: data) else {
                return .unreadable
            }
            return .loaded(map)
        } catch {
            return .unreadable
        }
    }

    /// Autosave: every minute while the session runs, when the app goes to the background, and when ARKit is
    /// interrupted. A save that the tracking state or the mapping does not allow is skipped, and says so in the log.
    private func startAutosave() {
        stopAutosave()
        guard autosaveName != nil else { return }
        autosaveTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            self?.autosaveNow()
        }
        autosaveObservers = [
            NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                self?.autosaveNow()
            },
        ]
    }

    private func stopAutosave() {
        autosaveTimer?.invalidate()
        autosaveTimer = nil
        for observer in autosaveObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        autosaveObservers = []
    }

    private func autosaveNow() {
        guard !isSavingWorldMap, let name = autosaveName else { return }
        isSavingWorldMap = true
        saveCurrentWorldMap(named: name) { [weak self] error, _ in
            self?.isSavingWorldMap = false
            if let error = error {
                print("[ScanAR] autosave skipped: \(error)")
            }
        }
    }

    /// Letters, digits, dashes and underscores only, because the name becomes a file name.
    private static func isValidWorldName(_ name: String) -> Bool {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        return !name.isEmpty && name.count <= 64 && name.unicodeScalars.allSatisfy { allowed.contains($0) }
    }

    /// The file for a world map, in Application Support. The folder is excluded from iCloud and device backups:
    /// a map describes the room, so it stays on this phone.
    private static func worldMapURL(named name: String) throws -> URL {
        let support = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var directory = support.appendingPathComponent("ScanWorldMaps", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory.appendingPathComponent(name + ".worldmap")
    }

    // MARK: - ARSessionDelegate

    // The callbacks below that send an event, or touch the camera, the map or the poses, do so only for the running scan's
    // own session (`session === arView?.session`), and send only while sendsSessionEvents is true. ARKit hands its
    // callbacks to the main queue, so one of a session already torn down can still arrive after the next session has
    // started: a start that waited for an end runs in the same turn as the teardown, and so does a start with other options.
    // The flag alone would pass it as the next session's, to the next page, and let it unlock or save the next session's
    // camera and map.

    public func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {
        guard sendsSessionEvents, session === arView?.session else { return }
        notifyListeners("tracking", data: ["state": ScanARPlugin.describe(camera.trackingState)])
    }

    public func session(_ session: ARSession, didFailWithError error: Error) {
        guard session === arView?.session else { return }
        unlockCamera()
        guard sendsSessionEvents else { return }
        notifyListeners("error", data: ["message": error.localizedDescription])
    }

    /// ARKit stops delivering frames while the app is in the background or another app has the camera. No pose
    /// events arrive until frames resume, so say so now: the web side must not keep the last tracking state.
    /// Once frames resume, each pose event carries the current tracking state.
    public func sessionWasInterrupted(_ session: ARSession) {
        guard session === arView?.session else { return }
        // Auto again while the camera is away; the next normal frame after it locks anew.
        unlockCamera()
        recentPoses = []
        autosaveNow()
        guard sendsSessionEvents else { return }
        notifyListeners("tracking", data: ["state": "notAvailable"])
    }

    /// ARKit resumes by itself: "it continues tracking from its last known state". The next pose event carries the
    /// tracking state, as after any other change, so nothing is sent from here.
    public func sessionInterruptionEnded(_ session: ARSession) {
        print("[ScanAR] interruption ended; \(autosaveName != nil ? "relocalizing into the Place's map" : "the session restarts")")
    }

    /// True for a named Place: ARKit keeps relocalizing into the session's map, which began as the Place's saved map, so
    /// the scan stays in the Place's coordinates. Apple: if the person does not go back, "the app stays in relocalizing
    /// state indefinitely", and stopping and starting the scan again starts from the saved map. False for any other
    /// session: "the session restarts immediately" in a new frame, rather than after ARKit's default few seconds.
    public func sessionShouldAttemptRelocalization(_ session: ARSession) -> Bool {
        return autosaveName != nil
    }

    public func session(_ session: ARSession, didUpdate frame: ARFrame) {
        // A session being ended sends nothing more, and its map is read from the session, not from these frames. A frame of a
        // session already torn down feeds neither the pose history, nor the exposure lock, nor the planes sent.
        guard sendsSessionEvents, session === arView?.session else { return }
        let now = frame.timestamp
        // Every frame: the pose for a captured frame's motion, and the exposure lock.
        recentPoses.append((now, displayOrientedTransform(of: frame.camera)))
        if recentPoses.count > 2 { recentPoses.removeFirst(recentPoses.count - 2) }
        updateCameraLock(for: frame)
        if now - lastPoseAt >= poseInterval {
            lastPoseAt = now
            notifyListeners("pose", data: [
                "timestamp": now,
                "transform": matrixArray(displayOrientedTransform(of: frame.camera)),
                "projection": matrixArray(projection(for: frame.camera)),
                "tracking": ScanARPlugin.describe(frame.camera.trackingState),
            ])
        }
        if now - lastPointsAt >= pointsInterval, let cloud = frame.rawFeaturePoints {
            lastPointsAt = now
            notifyListeners("points", data: ["timestamp": now, "points": flatPoints(cloud.points)])
        }
        if now - lastHitsAt >= hitsInterval, let view = arView {
            lastHitsAt = now
            notifyListeners("hits", data: hitGrid(in: view, from: frame.camera, timestamp: now))
        }
        if now - lastPlanesAt >= planesInterval {
            lastPlanesAt = now
            sendPlanes(frame.anchors, timestamp: now)
        }
    }

    // MARK: - Planes

    /// The planes ARKit holds, as the Android plugin sends ARCore's: at most once a second, and only when one changed. A
    /// plane ARKit no longer holds (merged into another) is named in `subsumed` once.
    private func sendPlanes(_ anchors: [ARAnchor], timestamp: TimeInterval) {
        let planes = anchors.compactMap { $0 as? ARPlaneAnchor }
        let held = Set(planes.map { ScanARPlugin.planeID($0) })
        var entries: [[String: Any]] = []
        var signatures: [String: String] = [:]
        for plane in planes.prefix(ScanARPlugin.maxPlanes) {
            let (entry, signature) = ScanARPlugin.planeEntry(plane)
            entries.append(entry)
            signatures[ScanARPlugin.planeID(plane)] = signature
        }
        let gone = sentPlanes.keys.filter { !held.contains($0) }
        let changed = signatures.contains { sentPlanes[$0.key] != $0.value }
        if gone.isEmpty && !changed { return }
        sentPlanes = signatures
        var data: [String: Any] = ["timestamp": timestamp, "planes": entries]
        if !gone.isEmpty { data["subsumed"] = gone }
        notifyListeners("planes", data: data)
    }

    private static func planeID(_ plane: ARPlaneAnchor) -> String {
        "arplane-\(plane.identifier.uuidString.lowercased())"
    }

    /// The surfaces ARKit names that the scanner has a tag for. A seat is left unnamed: it is a surface, not a chair.
    private static func semantic(of plane: ARPlaneAnchor) -> String? {
        guard ARPlaneAnchor.isClassificationSupported else { return nil }
        switch plane.classification {
        case .floor: return "floor"
        case .wall: return "wall"
        case .ceiling: return "ceiling"
        case .table: return "table"
        case .door: return "door"
        case .window: return "window"
        default: return nil
        }
    }

    /// One plane: its centre in the world, its rotation (local +Y is the normal) and its outline in its own x, z from that
    /// centre, with a signature that changes when the plane moves or grows by about a centimetre.
    private static func planeEntry(_ plane: ARPlaneAnchor) -> ([String: Any], String) {
        let centre = plane.center
        let world = plane.transform * SIMD4<Float>(centre.x, centre.y, centre.z, 1)
        var vertices = plane.geometry.boundaryVertices
        if vertices.count > maxPlaneVertices {
            let step = Double(vertices.count) / Double(maxPlaneVertices)
            vertices = (0..<maxPlaneVertices).map { vertices[Int(Double($0) * step)] }
        }
        let polygon = vertices.flatMap { [Double($0.x - centre.x), Double($0.z - centre.z)] }
        let semantic = ScanARPlugin.semantic(of: plane)
        let type: String
        if plane.alignment == .vertical {
            type = "VERTICAL"
        } else if semantic == "ceiling" || plane.transform.columns.1.y < 0 {
            type = "HORIZONTAL_DOWNWARD_FACING"
        } else {
            type = "HORIZONTAL_UPWARD_FACING"
        }
        var entry: [String: Any] = [
            "id": planeID(plane),
            "type": type,
            "position": [Double(world.x), Double(world.y), Double(world.z)],
            "rotation": quaternion(of: plane.transform),
            "polygon": polygon,
        ]
        if let semantic { entry["semantic"] = semantic }
        let signature = String(
            format: "%@ %@ %.2f %.2f %.2f %.2f %.2f %ld", type, semantic ?? "-", world.x, world.y, world.z,
            plane.planeExtent.width, plane.planeExtent.height, vertices.count)
        return (entry, signature)
    }

    // MARK: - Exposure and white balance

    /// Locks `lockDelay` after tracking reads normal. Once locked, looks once a second at how far the metered light is
    /// from the locked exposure: past `relockAboveEV` for `relockAfter` (a walk into a much darker or brighter room),
    /// the camera goes back to auto, and the next normal frame schedules a new lock.
    private func updateCameraLock(for frame: ARFrame) {
        guard case .normal = frame.camera.trackingState else { return }
        guard cameraLocked else {
            if pendingLock == nil { scheduleCameraLock() }
            return
        }
        guard frame.timestamp - lastDriftCheckAt >= 1,
              let device = ARWorldTrackingConfiguration.configurableCaptureDeviceForPrimaryCamera else { return }
        lastDriftCheckAt = frame.timestamp
        // Something else, such as ARKit resuming, put the camera back to automatic: lock again.
        if device.exposureMode == .continuousAutoExposure && device.isExposureModeSupported(.locked) {
            cameraLocked = false
            return
        }
        guard abs(device.exposureTargetOffset) > relockAboveEV else {
            driftSince = nil
            return
        }
        guard let since = driftSince else {
            driftSince = frame.timestamp
            return
        }
        if frame.timestamp - since >= relockAfter {
            unlockCamera()
        }
    }

    private func scheduleCameraLock() {
        let work = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.pendingLock = nil
            // Tracking left normal meanwhile: the next normal frame schedules another.
            guard let frame = self.arView?.session.currentFrame, case .normal = frame.camera.trackingState else { return }
            self.lockCamera(at: frame.timestamp)
        }
        pendingLock = work
        DispatchQueue.main.asyncAfter(deadline: .now() + lockDelay, execute: work)
    }

    /// Locks exposure and white balance where the automatic control settled. A slower shutter than `lockedShutter` is
    /// shortened to it and ISO raised to keep the brightness, because motion blur costs a reconstruction more than noise
    /// does. In a room too dark for that at the sensor's highest ISO, the shutter stays as long as the brightness needs.
    private func lockCamera(at timestamp: TimeInterval) {
        guard let device = ARWorldTrackingConfiguration.configurableCaptureDeviceForPrimaryCamera else { return }
        do {
            try device.lockForConfiguration()
        } catch {
            print("[ScanAR] exposure and white balance not locked: \(error.localizedDescription)")
            return
        }
        defer { device.unlockForConfiguration() }
        let current = device.exposureDuration.seconds
        if current.isFinite, current > lockedShutter, device.isExposureModeSupported(.custom) {
            // Duration and ISO are clamped to the format's ranges: a value outside them raises an exception.
            let format = device.activeFormat
            let light = current * Double(device.iso)
            let wanted = max(lockedShutter, light / Double(format.maxISO))
            let seconds = min(max(wanted, format.minExposureDuration.seconds), format.maxExposureDuration.seconds)
            let iso = min(max(Float(light / seconds), format.minISO), format.maxISO)
            device.setExposureModeCustom(
                duration: CMTime(seconds: seconds, preferredTimescale: 1_000_000), iso: iso, completionHandler: nil)
            cameraLocked = true
        } else if device.isExposureModeSupported(.locked) {
            device.exposureMode = .locked
            cameraLocked = true
        }
        if device.isWhiteBalanceModeSupported(.locked) {
            device.whiteBalanceMode = .locked
            cameraLocked = true
        }
        driftSince = nil
        lastDriftCheckAt = timestamp
    }

    /// Gives exposure and white balance back to automatic control, and drops a lock not yet made. Call on the main queue.
    private func unlockCamera() {
        pendingLock?.cancel()
        pendingLock = nil
        driftSince = nil
        guard cameraLocked, let device = ARWorldTrackingConfiguration.configurableCaptureDeviceForPrimaryCamera else { return }
        do {
            try device.lockForConfiguration()
        } catch {
            // Still locked, so a later call tries again.
            print("[ScanAR] exposure and white balance not restored: \(error.localizedDescription)")
            return
        }
        defer { device.unlockForConfiguration() }
        if device.isExposureModeSupported(.continuousAutoExposure) {
            device.exposureMode = .continuousAutoExposure
        }
        if device.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) {
            device.whiteBalanceMode = .continuousAutoWhiteBalance
        }
        cameraLocked = false
    }

    // MARK: - What a captured frame was taken with

    /// The pinhole of the portrait image in the pixels of a `width` x `height` JPEG of it. `camera.intrinsics` describes
    /// the sensor image (landscape, `imageResolution`). A quarter turn clockwise puts sensor pixel (u, v) at
    /// (sensor height − v, u), so the focal lengths swap and the principal point turns with them, then both scale.
    private func portraitIntrinsics(of camera: ARCamera, width: Int, height: Int) -> (fx: Double, fy: Double, cx: Double, cy: Double) {
        let k = camera.intrinsics
        let sensor = camera.imageResolution
        let sx = Double(width) / Double(sensor.height)
        let sy = Double(height) / Double(sensor.width)
        return (
            fx: Double(k[1][1]) * sx,
            fy: Double(k[0][0]) * sy,
            cx: (Double(sensor.height) - Double(k[2][1])) * sx,
            cy: Double(k[2][0]) * sy
        )
    }

    /// ARKit's exposure time and offset for the frame, and the camera's ISO and lock state as it is read.
    private func exposure(of camera: ARCamera) -> [String: Any] {
        var result: [String: Any] = [
            "durationS": camera.exposureDuration,
            "offsetEv": Double(camera.exposureOffset),
        ]
        if let device = ARWorldTrackingConfiguration.configurableCaptureDeviceForPrimaryCamera {
            result["iso"] = Double(device.iso)
            result["locked"] = device.exposureMode == .locked || device.exposureMode == .custom
            result["whiteBalanceLocked"] = device.whiteBalanceMode == .locked
        }
        return result
    }

    /// The motion blur of `frame` in pixels of an image with focal length `focalPx`: how fast the camera turned across
    /// the image (pitch and yaw; roll smears only towards the edges) plus how fast it moved across it at the median
    /// feature-point depth, over the exposure. Nil without a pose just before the frame.
    private func motionBlurPixels(of frame: ARFrame, focalPx: Double) -> Double? {
        guard let before = recentPoses.last(where: { $0.timestamp < frame.timestamp }),
              frame.timestamp - before.timestamp <= motionWindow else { return nil }
        let now = displayOrientedTransform(of: frame.camera)
        let dt = Float(frame.timestamp - before.timestamp)
        let r0 = ScanARPlugin.rotation(of: before.transform)
        let r1 = ScanARPlugin.rotation(of: now)
        // The turn from the earlier camera to this one, in camera axes.
        let turn = simd_quatf(r0.transpose * r1)
        let angle = turn.angle > .pi ? turn.angle - 2 * .pi : turn.angle
        let omega = abs(angle) > 1e-6 ? turn.axis * (angle / dt) : SIMD3<Float>(repeating: 0)
        let moved = SIMD3<Float>(
            now.columns.3.x - before.transform.columns.3.x,
            now.columns.3.y - before.transform.columns.3.y,
            now.columns.3.z - before.transform.columns.3.z) / dt
        let velocity = r1.transpose * moved
        let depth = medianDepth(of: frame.rawFeaturePoints, from: now) ?? blurDepthWithoutPoints
        let turning = simd_length(SIMD2<Float>(omega.x, omega.y))
        let sliding = simd_length(SIMD2<Float>(velocity.x, velocity.y)) / depth
        let blur = focalPx * frame.camera.exposureDuration * Double(turning + sliding)
        return blur.isFinite ? blur : nil
    }

    /// The median depth, along the view axis, of the feature points in front of the camera. Nil without any.
    private func medianDepth(of cloud: ARPointCloud?, from cameraToWorld: simd_float4x4) -> Float? {
        guard let points = cloud?.points, !points.isEmpty else { return nil }
        let worldToCamera = simd_inverse(cameraToWorld)
        var depths = points.compactMap { point -> Float? in
            let depth = -(worldToCamera * SIMD4<Float>(point, 1)).z
            return depth > 0.05 ? depth : nil
        }
        guard !depths.isEmpty else { return nil }
        depths.sort()
        return depths[depths.count / 2]
    }

    // MARK: - Helpers

    /// The camera image's aspect in portrait: the sensor is landscape, so its height over its width.
    private func portraitAspect(of resolution: CGSize) -> CGFloat {
        guard resolution.width > 0 else { return 0.75 }
        return resolution.height / resolution.width
    }

    /// The largest rect of the given aspect that fits inside `bounds`, centred. The camera is shown whole.
    private func containedRect(in bounds: CGRect, aspect: CGFloat) -> CGRect {
        guard aspect > 0, bounds.width > 0, bounds.height > 0 else { return bounds }
        var width = bounds.width
        var height = width / aspect
        if height > bounds.height {
            height = bounds.height
            width = height * aspect
        }
        return CGRect(
            x: bounds.minX + (bounds.width - width) / 2,
            y: bounds.minY + (bounds.height - height) / 2,
            width: width,
            height: height
        )
    }

    private func projection(for camera: ARCamera) -> simd_float4x4 {
        let size = cameraRect.size
        return camera.projectionMatrix(for: .portrait, viewportSize: size, zNear: nearM, zFar: farM)
    }

    /// The camera-to-world transform in the portrait display's orientation, the one the projection and the JPEG are in:
    /// the inverse of the portrait view matrix. `camera.transform` is the sensor's, a quarter turn about the view axis
    /// from it. Same position, so a distance can still read `camera.transform`.
    private func displayOrientedTransform(of camera: ARCamera) -> simd_float4x4 {
        return simd_inverse(camera.viewMatrix(for: .portrait))
    }

    /// Column-major, so the web side can read it straight into a three.js matrix.
    private func matrixArray(_ m: simd_float4x4) -> [Double] {
        var out: [Double] = []
        for column in [m.columns.0, m.columns.1, m.columns.2, m.columns.3] {
            out += [Double(column.x), Double(column.y), Double(column.z), Double(column.w)]
        }
        return out
    }

    private func flatPoints(_ points: [SIMD3<Float>]) -> [Double] {
        let step = max(1, points.count / pointsPerEvent)
        var out: [Double] = []
        out.reserveCapacity(min(points.count, pointsPerEvent) * 3)
        var index = 0
        while index < points.count {
            let p = points[index]
            out += [Double(p.x), Double(p.y), Double(p.z)]
            index += step
        }
        return out
    }

    /// The camera frame turned to portrait, at `width` x `height`, as a JPEG: resized (Lanczos) when that is smaller
    /// than the frame, and encoded once.
    private func portraitJPEG(from buffer: CVPixelBuffer, width: Int, height: Int, quality: CGFloat) -> Data? {
        var image = CIImage(cvPixelBuffer: buffer).oriented(.right)
        let full = image.extent
        if CGFloat(width) < full.width || CGFloat(height) < full.height {
            let sx = CGFloat(width) / full.width
            let sy = CGFloat(height) / full.height
            let scale = CIFilter.lanczosScaleTransform()
            // Clamped, so the filter does not blend the border with nothing.
            scale.inputImage = image.clampedToExtent()
            scale.scale = Float(sy)
            scale.aspectRatio = Float(sx / sy)
            guard let output = scale.outputImage else { return nil }
            image = output
        }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        guard let cgImage = ciContext.createCGImage(image, from: rect) else { return nil }
        return UIImage(cgImage: cgImage).jpegData(compressionQuality: quality)
    }

    /// The size a frame is encoded at so its long edge is at most `longEdge`, rounded as the page rounds it
    /// (fitLongEdge, src/capture/frame-image.ts). Never larger than it is.
    private static func fitted(width: Int, height: Int, longEdge: Int?) -> (width: Int, height: Int) {
        guard let longEdge = longEdge, longEdge > 0, max(width, height) > longEdge else { return (width, height) }
        let scale = Double(longEdge) / Double(max(width, height))
        return (max(1, Int((Double(width) * scale).rounded())), max(1, Int((Double(height) * scale).rounded())))
    }

    /// The upper 3x3 block of a transform: its rotation.
    private static func rotation(of m: simd_float4x4) -> simd_float3x3 {
        return simd_float3x3(
            SIMD3<Float>(m.columns.0.x, m.columns.0.y, m.columns.0.z),
            SIMD3<Float>(m.columns.1.x, m.columns.1.y, m.columns.1.z),
            SIMD3<Float>(m.columns.2.x, m.columns.2.y, m.columns.2.z))
    }

    /// The depth map in metres, rotated to portrait like the JPEG, as Float32 little-endian, row-major.
    private func portraitDepth(from buffer: CVPixelBuffer) -> [String: Any]? {
        guard CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_DepthFloat32 else { return nil }
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        // Rotating 90° clockwise: input (x, y) lands at output column (height - 1 - y), row x.
        var out = Data(count: width * height * MemoryLayout<Float32>.size)
        out.withUnsafeMutableBytes { raw in
            let destination = raw.bindMemory(to: Float32.self)
            for row in 0..<height {
                let source = (base + row * stride).assumingMemoryBound(to: Float32.self)
                for column in 0..<width {
                    destination[column * height + (height - 1 - row)] = source[column]
                }
            }
        }
        return [
            "width": height,
            "height": width,
            "metersBase64": out.base64EncodedString(),
        ]
    }

    /// A raycast from a normalised point of the camera rect. Estimated planes answer where no plane is
    /// detected yet, which is what the overlay needs to place a point on a surface. The view casts the ray
    /// from its camera through the point, and its session answers the query.
    private func sample(atNormalized x: CGFloat, _ y: CGFloat, in view: ARView, from camera: ARCamera) -> [String: Any] {
        let point = CGPoint(x: view.bounds.width * x, y: view.bounds.height * y)
        guard let hit = view.raycast(from: point, allowing: .estimatedPlane, alignment: .any).first else {
            return ["hit": false]
        }
        let column = hit.worldTransform.columns.3
        let position = SIMD3<Float>(column.x, column.y, column.z)
        let cameraPosition = camera.transform.columns.3
        let distance = simd_distance(position, SIMD3<Float>(cameraPosition.x, cameraPosition.y, cameraPosition.z))
        return [
            "hit": true,
            "position": [Double(position.x), Double(position.y), Double(position.z)],
            "rotation": ScanARPlugin.quaternion(of: hit.worldTransform),
            "distance": Double(distance),
        ]
    }

    private func hitGrid(in view: ARView, from camera: ARCamera, timestamp: TimeInterval) -> [String: Any] {
        let cols = hitGridSize
        let rows = hitGridSize
        var samples: [[String: Any]] = []
        samples.reserveCapacity(cols * rows)
        for row in 0..<rows {
            for col in 0..<cols {
                let x = (CGFloat(col) + 0.5) / CGFloat(cols)
                let y = (CGFloat(row) + 0.5) / CGFloat(rows)
                samples.append(sample(atNormalized: x, y, in: view, from: camera))
            }
        }
        return ["timestamp": timestamp, "cols": cols, "rows": rows, "samples": samples]
    }

    /// The rotation of a world transform as x, y, z, w. For a hit, the Y axis is the surface normal, so an item
    /// placed on a surface can turn to face it. Shepperd's method, from the upper 3x3 block (column-major).
    private static func quaternion(of m: simd_float4x4) -> [Double] {
        let r00 = m.columns.0.x, r10 = m.columns.0.y, r20 = m.columns.0.z
        let r01 = m.columns.1.x, r11 = m.columns.1.y, r21 = m.columns.1.z
        let r02 = m.columns.2.x, r12 = m.columns.2.y, r22 = m.columns.2.z
        let trace = r00 + r11 + r22
        let x: Float, y: Float, z: Float, w: Float
        if trace > 0 {
            let s = (trace + 1).squareRoot() * 2
            w = 0.25 * s
            x = (r21 - r12) / s
            y = (r02 - r20) / s
            z = (r10 - r01) / s
        } else if r00 > r11 && r00 > r22 {
            let s = (1 + r00 - r11 - r22).squareRoot() * 2
            w = (r21 - r12) / s
            x = 0.25 * s
            y = (r01 + r10) / s
            z = (r02 + r20) / s
        } else if r11 > r22 {
            let s = (1 + r11 - r00 - r22).squareRoot() * 2
            w = (r02 - r20) / s
            x = (r01 + r10) / s
            y = 0.25 * s
            z = (r12 + r21) / s
        } else {
            let s = (1 + r22 - r00 - r11).squareRoot() * 2
            w = (r10 - r01) / s
            x = (r02 + r20) / s
            y = (r12 + r21) / s
            z = 0.25 * s
        }
        return [Double(x), Double(y), Double(z), Double(w)]
    }

    private static func describe(_ state: ARCamera.TrackingState) -> String {
        switch state {
        case .normal:
            return "normal"
        case .notAvailable:
            return "notAvailable"
        case .limited(let reason):
            switch reason {
            case .initializing: return "limited.initializing"
            case .excessiveMotion: return "limited.excessiveMotion"
            case .insufficientFeatures: return "limited.insufficientFeatures"
            case .relocalizing: return "limited.relocalizing"
            @unknown default: return "limited"
            }
        @unknown default:
            return "notAvailable"
        }
    }
}
