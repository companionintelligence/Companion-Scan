import ARKit
import AVFoundation
import Capacitor
import CoreImage.CIFilterBuiltins
import CoreLocation
import Foundation
import OSLog
import RealityKit
import UIKit
import simd

/// The entire payload of the optional diagnostic event. No error strings, frame data, paths or identifiers.
/// The bundled web app owns consent, rate limiting and delivery. Native code has no reporting endpoint.
enum ScanDiagnostic: String, CaseIterable, Sendable {
    case trackingFailed = "tracking_failed"
    case cameraFailed = "camera_failed"
    case saveFailed = "save_failed"
    case roomFailed = "room_failed"

    var payload: [String: String] { ["code": rawValue] }
}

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
///     `jpegQuality`), so the picture is resized and encoded here, once. The hit grid's raycasts run off the main queue
///     (castHitGrid), so the frames ARKit delivers there are never held up by them.
///   - Locks exposure and white balance a second after tracking turns normal, with the shutter at about 1/250 s and
///     ISO raised to match, and gives both back to auto on stop, on an error and on an interruption. Focus stays
///     automatic. Limited tracking restores metering until normal tracking has settled again.
///     The lock and the blur estimate follow the approach of Splatelier
///     (https://github.com/shuta-ochiai/Splatelier, Apache-2.0, commit 93e26aa); no code of it is copied.
///   - Returns LiDAR depth in metres with captureFrame({ depth: true }) on a device that has it,
///     aligned to the same portrait orientation as the JPEG.
///   - Reports an ARKit interruption (the app in the background, or another app using the camera) as tracking
///     "notAvailable" straight away, so the web side never keeps a stale tracking state.
///   - Ends the session when ARKit fails it (session(_:didFailWithError:)): tracking "notAvailable", then a `failed`
///     event with ARKit's error code, and the same end as stop(), the map saved first only when the session was healthy.
///     captureFrame() refuses from then until the next start().
///   - Saves the world map under a name, and starts a session from the saved map of that name, so scans of one
///     room share coordinates. Maps stay in Application Support and are excluded from backup. A saved map ARKit
///     refuses (invalidWorldMap) is not tried again: the session starts without it, and says `rejected`.
///     A map that does not match during initial relocalization also starts a fresh frame after a bounded wait.
///     The unmatched map stays on disk. A previously tracked walk never takes this timeout.
///   - Autosaves a named place's map every minute, when the app is about to leave the front and when it goes to the
///     background, when ARKit is interrupted, and on stop. A save needs normal tracking and enough of the room mapped.
///     Saves run one at a time, each inside a background task, so one that leaving the app starts is written whole.
///   - Ends the scan session with the page that ran it: stop(), or the web view loading another page or losing its
///     content process (removeAllListeners). The session's events stop at once, and the page removes its listeners
///     only after stop() answers.
///   - Opens the on-device splat solve: guided capture and Gaussian splat training on the phone
///     (ScanARPlugin+SplatSolve.swift, mobile/ios/SplatKit).
///   - Takes the room with Apple's RoomPlan on the scan's own session as the scan ends, when the page asks
///     (captureRoom, ScanARPlugin+RoomPlan.swift): a prototype, on an iPhone with LiDAR, off unless the person turns it on.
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
/// runs. A refusal arrives as session(_:didFailWithError:) and goes to the web side as the `failed` event (ARError
/// code 103, cameraUnauthorized), which the page reads as a refused camera (src/ar/native.ts, onSessionFailed). There
/// is no permission step in start().
///
/// Resume: ARKit resumes an interrupted session by itself (sessionInterruptionEnded). Left to its default, it then
/// "spends a few seconds trying to relocalize before restarting your session", and a restart is a new coordinate
/// frame (ARSessionObserver, sessionShouldAttemptRelocalization). A named Place's session asks ARKit to keep
/// relocalizing into the session's own map instead, so the scan stays in the Place's frame. Any other session
/// restarts at once, and its first frame in the new coordinate frame sends `reset`, with the session's number, before
/// its pose, so the page starts a new epoch there and not on a guess.
///
/// The mobile-build workflow compiles this file when it is run by hand (workflow_dispatch). It is not a push or
/// pull request check. ARKit behaviour (tracking, interruptions, relocalization, depth, autosave) runs only on a
/// device, so verify it there before relying on it.
@objc(ScanARPlugin)
public class ScanARPlugin: CAPPlugin, CAPBridgedPlugin, ARSessionDelegate {
    public let identifier = "ScanARPlugin"
    public let jsName = "ScanAR"

    public override func load() {
        super.load()
        // The web view may be suspended before its visibility listener can release either manager.
        NotificationCenter.default.addObserver(self, selector: #selector(suspendLocation),
                                               name: UIApplication.willResignActiveNotification, object: nil)
    }

    @objc private func suspendLocation() {
        stopLocationFeed()
        headingStream?.stop()
    }

    /// Main queue only. Never queue failures for a future listener or a later opt-in.
    func reportDiagnostic(_ event: ScanDiagnostic, when failed: Bool = true) {
        guard failed, hasListeners("diagnostic") else { return }
        notifyListeners("diagnostic", data: event.payload, retainUntilConsumed: false)
    }

    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "captureFrame", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hitTest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveWorldMap", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openGeoView", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeGeoView", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSplatSolve", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeSplatSolve", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listSplats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareSplat", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "captureRoom", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeKeptFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listKeptFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareKeptFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteKeptFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startLocation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopLocation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "heading", returnType: CAPPluginReturnPromise),
    ]

    /// Event cadence, in seconds. Pose is what the overlay needs each frame; the rest is coarser.
    private let pointsInterval: TimeInterval = 0.2
    private let hitsInterval: TimeInterval = 0.5
    private let planesInterval: TimeInterval = 1.0
    /// The most planes in one event, and the most outline vertices of one, as the Android plugin sends.
    private static let maxPlanes = 100
    private static let maxPlaneVertices = 64
    /// What a points event thins the feature-point cloud toward, not a cap: `flatPoints` sends every step-th point, the
    /// step being the cloud's size over this, rounded down and at least 1, so an event carries up to 2,999 points
    /// (tests/unit/node/native_provider.test.ts).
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
    /// One shutter capture and one keyframe can be in flight together. Do not pin extra camera
    /// buffers when the caller times out and asks again before the encoder has caught up.
    private var pendingEncodes = 0
    /// The hit grid's raycasts run here, off the main queue, for the same reason (castHitGrid).
    private let hitQueue = DispatchQueue(label: "com.companionintelligence.scan.hits", qos: .userInitiated)
    /// True while a grid is being cast, so the next one waits for its turn instead of piling up behind a slow one.
    private var isCastingHitGrid = false
    /// Saves and loads of world maps run here, one at a time, off the main queue: a map can be tens of megabytes.
    private let worldMapQueue = DispatchQueue(label: "com.companionintelligence.scan.worldmap", qos: .utility)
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
    /// How the sensor's image turns to stand upright on the screen. Set with cameraRect, so a pose, its projection and a
    /// photo are always of one shape.
    private var frameTurn: ScanFrameTurn = .clockwise
    private var hitGridSize = 20
    private var depthRequested = false
    /// True while the running session was started with the LiDAR layer (start's `lidar`): its frames carry ARKit's scene depth, and
    /// `lidar` events go to the page (ScanARPlugin+Lidar.swift).
    var lidarRequested = false
    /// When the last `lidar` event was sent, on the frames' clock.
    var lastLidarAt: TimeInterval = 0
    /// The least time between `lidar` events, in seconds: a batch of a few thousand points twice a second, not one a frame.
    let lidarInterval: TimeInterval = 0.5
    /// Whether this session has logged a frame that would not read as points, so one line says so and not two a second.
    var lidarUnreadableLogged = false
    /// "loaded", "missing" or "unreadable" when the last start() was given a world map name, and "rejected" once ARKit
    /// has refused the map it loaded (restartWithoutMap). Nil when none was.
    private var worldMapState: String?
    /// The world name the running session was started with, as the caller sent it. Nil when none.
    private var currentWorldRequest: String?
    /// The valid world name the running session saves to. Nil when the session does not autosave.
    private var autosaveName: String?
    private var autosaveTimer: Timer?
    private var autosaveObservers: [NSObjectProtocol] = []
    /// True from the moment a save begins until its file is written or it fails: one save at a time, whoever asks
    /// (saveCurrentWorldMap). Two at once would race on the file and on its `.previous` copy.
    private var isSavingWorldMap = false
    /// Saves asked for while one runs, in order: each runs once the one before it has finished. The autosave skips
    /// instead (autosaveNow); stop() and saveWorldMap() wait their turn.
    private var savesWaiting: [() -> Void] = []
    /// Counts the saves that have asked ARKit for a map, so a map handed over late is written only if no save has begun
    /// since (writeLateWorldMap).
    private var savesBegun = 0
    /// How long a save waits for ARKit to hand over the map before it answers that it failed, in seconds, so the saves and
    /// the stop() behind it go on. A map handed over later is still written (writeLateWorldMap). Not measured: each save
    /// logs how long ARKit took (logHandover), which Checklist D row 19 records on a large Place.
    private let saveTimeout: TimeInterval = 10
    /// Why ARKit stopped the scan's session, as the `failed` event said, until the next start(). captureFrame() refuses
    /// with it, so the page is never handed the last frame of a session that has failed.
    private var failure: String?
    /// The running session's number: 1 from start(), and one more each time ARKit starts it again in a new coordinate
    /// frame. The `reset` event that says so carries the new number, so the page counts each restart once.
    private var sessionNumber = 0
    /// Why the session's next frame is in a new coordinate frame, set when ARKit is about to start it again: that frame
    /// sends `reset` before its pose. Nil otherwise.
    private var pendingReset: String?
    /// A start() given a saved map, whose reply waits to say whether ARKit took it: answered at the session's first
    /// frame, when ARKit refuses the map (worldMap "rejected"), when the session fails or ends first, or after
    /// `mapAnswerTimeout`. Nil when no reply waits.
    private var pendingStart: CAPPluginCall?
    private let mapAnswerTimeout: TimeInterval = 3
    /// True while start() reads a saved map off the main queue, before its session runs. The calls afterSessionEnds holds
    /// back wait for it too, and an end asked for meanwhile (stop(), a page that has gone) cancels it (sessionEnds).
    private var isStartingSession = false
    /// Counts the ends asked for (endSession), so a start whose map was still being read when one came does not run.
    private var sessionEnds = 0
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
    /// Recovery may start a new tracking epoch even when the floor has not moved.
    private var refreshPlanes = false
    private var recovery = ScanTrackingRecovery()
    private static let trackingLog = Logger(subsystem: "com.companionintelligence.scan", category: "Tracking")
    /// A valid map that could not be matched at startup may belong to a different room.
    private var unmatchedMap: String?
    /// Each plane last sent, by id, as a coarse signature.
    private var sentPlanes: [String: String] = [:]
    private var savedWebViewOpaque = true
    private var savedWebViewBackground: UIColor?
    private var savedScrollBackground: UIColor?
    /// The idle timer's setting before a scan kept the screen awake (runSession), put back when it ends (tearDown).
    private var savedIdleTimerDisabled = false
    /// The geo view once UIKit has shown it (openGeoView), until it closes. Nil otherwise.
    private var geoView: GeoViewController?
    /// The geo view while UIKit is presenting it, before it is shown. It counts as open, so no scan starts under it.
    private var presentingGeoView: GeoViewController?
    /// closeGeoView() calls that came while the geo view was being presented: answered once it is shown and closed again.
    private var closesWaiting: [CAPPluginCall] = []
    /// The splat solve while it is open (openSplatSolve). Nil otherwise.
    var splatSolve: UIViewController?
    /// RoomPlan's screen while it is open over a scan (captureRoom, ScanARPlugin+RoomPlan.swift). Nil otherwise.
    var roomCapture: UIViewController?
    /// Core Location while the page watches its position (startLocation, ScanARPlugin+Location.swift). Nil otherwise.
    var locationFeed: ScanLocationFeed?
    /// Core Location's heading for heading() (G31), made on the first call. Nil until then.
    var headingStream: HeadingStream?
    /// What ARKit is busy with, for ScanARPlugin+SplatSolve.swift: ARKit runs one session at a time.
    var isScanRunning: Bool { arView != nil }
    var isGeoViewOpen: Bool { geoView != nil || presentingGeoView != nil }

    // MARK: - Capabilities

    @objc func capabilities(_ call: CAPPluginCall) {
        let supported = ARWorldTrackingConfiguration.isSupported
        var result: [String: Any] = [
            "platform": "ios",
            "engine": supported ? "arkit" : "none",
            "supported": supported,
            "depth": ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth),
            // The LiDAR layer's points (ScanARPlugin+Lidar.swift): ARKit's scene depth, which only a device with a LiDAR scanner has.
            "lidar": supported && ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth),
            "worldMap": supported,
            // captureFrame() resizes and encodes to the size asked for, and says the lens, exposure and motion blur.
            "keyframeJpeg": supported,
            // `planes` events, in the Android plugin's form (NativePlanesEvent, src/ar/native-bridge.ts).
            "planes": supported,
            "splatSolve": supported && ScanARPlugin.canSolveSplats,
            // captureRoom(): RoomPlan, which needs LiDAR (ScanARPlugin+RoomPlan.swift).
            "roomPlan": supported && ScanARPlugin.canCaptureRooms,
        ]
        if !supported {
            result["reason"] = "ARKit world tracking is not available on this device."
        }
        call.resolve(result)
    }

    // MARK: - Geo view

    /// Opens this app's page in Settings, where its camera is turned on (src/ui/fp/cant-start.ts). iOS closes the app when
    /// the camera's switch is changed there, so the app opens again on Home.
    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("Settings has no page for the app.")
                return
            }
            UIApplication.shared.open(url) { opened in
                if opened { call.resolve() } else { call.reject("Settings did not open.") }
            }
        }
    }

    /// Opens the geo view (GeoViewController.swift): one label per Place at its pin, placed by ARKit geo tracking where
    /// it covers the phone and by GPS and compass elsewhere. A viewer, not a capture path (ADR 0014). It runs its own
    /// ARKit session, so it is refused while this plugin's scan session runs: ARKit runs one session at a time. A scan that
    /// is being ended is waited for instead (afterSessionEnds). The scanner's view, configuration and saved world maps are
    /// never touched.
    ///
    /// UIKit refuses to present over another screen (a share sheet, the sign-in sheet) without a word, and then never calls
    /// the completion. So the call is refused when something is already shown over the app, and refused too when UIKit did
    /// not take the presentation, rather than left unanswered with the geo view read as open, which refuses every scan.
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
                guard !self.isGeoViewOpen else {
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
                guard presenter.presentedViewController == nil else {
                    call.reject("Close what is open over the app before opening the geo view.")
                    return
                }
                let controller = GeoViewController(places: places) { [weak self] in
                    self?.geoView = nil
                    self?.notifyListeners("geoViewClosed", data: [:])
                }
                controller.modalPresentationStyle = .fullScreen
                // Open while UIKit presents it, so no scan starts under it, and open for good once it is shown.
                self.presentingGeoView = controller
                presenter.present(controller, animated: true) {
                    // Shown after the call was refused below: nothing would track it, close it or keep a scan from starting
                    // under it, so it goes at once.
                    guard self.presentingGeoView === controller else {
                        controller.dismiss(animated: false)
                        return
                    }
                    self.presentingGeoView = nil
                    self.geoView = controller
                    call.resolve(["shown": places.count])
                    self.closeGeoViewForWaitingCalls()
                }
                // UIKit sets presentedViewController as it takes a presentation. Without it nothing was shown, and the
                // completion above will not run; if UIKit shows it later all the same, the completion closes it.
                guard presenter.presentedViewController === controller else {
                    self.presentingGeoView = nil
                    call.reject("The geo view could not be shown over the app.")
                    self.closeGeoViewForWaitingCalls()
                    return
                }
            }
        }
    }

    /// Closes the geo view if it is open, or as soon as it is shown while UIKit is still presenting it (a screen cannot be
    /// dismissed mid-presentation). Resolves either way.
    @objc func closeGeoView(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.presentingGeoView != nil {
                self.closesWaiting.append(call)
                return
            }
            guard let controller = self.geoView else {
                call.resolve()
                return
            }
            controller.dismiss(animated: true) {
                call.resolve()
            }
        }
    }

    /// Answers the closeGeoView() calls that came while the geo view was being presented: it is closed now that it is up,
    /// and they resolve once it is gone, or at once when it was never shown.
    private func closeGeoViewForWaitingCalls() {
        let waiting = closesWaiting
        closesWaiting = []
        guard !waiting.isEmpty else { return }
        guard let controller = geoView else {
            waiting.forEach { $0.resolve() }
            return
        }
        controller.dismiss(animated: true) {
            waiting.forEach { $0.resolve() }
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
        // The LiDAR layer, which the page asks for only where capabilities() says `lidar` and the person turned it on. Refused like a
        // depth the device cannot give, so the reply is always about the session the caller asked for.
        let wantLidar = call.getBool("lidar") ?? false
        if wantLidar && !ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
            call.reject("This device has no LiDAR depth sensor, so the LiDAR layer is unavailable.")
            return
        }
        let request = StartRequest(depth: wantDepth, lidar: wantLidar, hitGrid: call.getInt("hitGrid") ?? 20, worldMap: call.getString("worldMap"))

        DispatchQueue.main.async {
            // A stop still saving the map would tear down the session this start finds, and a start still reading its map
            // would be overtaken: both are waited for (afterSessionEnds).
            self.afterSessionEnds(call) {
                self.beginStart(call, request)
            }
        }
    }

    /// What a start() asked for.
    private struct StartRequest {
        let depth: Bool
        let lidar: Bool
        let hitGrid: Int
        let worldMap: String?
    }

    /// start() on the main queue, once no session is being ended or started. A saved map is read off the main queue
    /// before the session runs (runSession).
    private func beginStart(_ call: CAPPluginCall, _ request: StartRequest) {
        guard bridge?.webView?.superview != nil else {
            call.reject("The web view is not ready to place the camera behind.")
            return
        }
        // The geo view runs its own ARKit session, and ARKit runs one at a time (openGeoView refuses the other way).
        guard !isGeoViewOpen else {
            call.reject("Close the geo view before starting a scan: ARKit runs one session at a time.")
            return
        }
        guard splatSolve == nil else {
            call.reject("Close the splat capture before starting a scan: ARKit runs one session at a time.")
            return
        }
        if arView != nil {
            // The same options answer with the session already running. Different options start it again, so the reply
            // always describes the session the caller asked for. The running session ends as stop() ends it, a named
            // Place's map saved first, and this start goes on as one that waited for that stop.
            if currentWorldRequest == request.worldMap && depthRequested == request.depth && lidarRequested == request.lidar {
                hitGridSize = max(2, min(request.hitGrid, 40))
                call.resolve(startResult())
                return
            }
            endSession {}
            afterSessionEnds(call) {
                self.beginStart(call, request)
            }
            return
        }
        // A name that cannot be a file name has no saved map: it reports missing and starts without one (runSession).
        guard let name = request.worldMap, ScanARPlugin.isValidWorldName(name) else {
            runSession(call, request, map: nil)
            return
        }
        // A map can be tens of megabytes, so it is read off the main queue, on the queue the saves write on, after any save
        // of it that is under way.
        isStartingSession = true
        let ends = sessionEnds
        worldMapQueue.async {
            let map = ScanARPlugin.loadWorldMap(named: name)
            DispatchQueue.main.async {
                self.isStartingSession = false
                if self.sessionEnds == ends {
                    self.runSession(call, request, map: map)
                } else {
                    call.reject("The scan was stopped before it started.")
                }
                self.runAfterEnd()
            }
        }
    }

    /// Runs the session start() asked for, from `map` when one was read for it, and answers the call: at once, or, when
    /// ARKit was given a saved map, once it has taken or refused it (pendingStart). Call on the main queue.
    private func runSession(_ call: CAPPluginCall, _ request: StartRequest, map: WorldMapLoad?) {
        // Checked again: the page can change while a map is read.
        guard let webView = self.bridge?.webView, let container = webView.superview else {
            call.reject("The web view is not ready to place the camera behind.")
            return
        }
        let configuration = ARWorldTrackingConfiguration()
        configuration.planeDetection = [.horizontal, .vertical]
        // Scene depth is what the keyframes' depth maps and the LiDAR layer both read, so either one asks for it, and neither asked
        // leaves the session as it always was.
        if request.depth || request.lidar {
            configuration.frameSemantics.insert(.sceneDepth)
        }
        // A saved map starts the session in that room's coordinates, so this scan lines up with the earlier one.
        // A name that cannot be a file name has no saved map, so it reports missing and starts without one.
        self.currentWorldRequest = request.worldMap
        self.autosaveName = nil
        self.worldMapState = nil
        if let requested = request.worldMap {
            if ScanARPlugin.isValidWorldName(requested) {
                self.autosaveName = requested
                switch map ?? .missing {
                case .loaded(let saved):
                    configuration.initialWorldMap = saved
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
        self.frameTurn = ScanFrameTurn(screen: self.screenOrientation)
        let rect = self.fittedCameraRect(in: webView, of: configuration)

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
        // A walk goes long stretches without a touch, so the screen must not dim and lock. RoomPlan's screen runs on this
        // session, so it is covered too.
        self.savedIdleTimerDisabled = UIApplication.shared.isIdleTimerDisabled
        UIApplication.shared.isIdleTimerDisabled = true
        print("[ScanAR] ARSession started (planeDetection=\(configuration.planeDetection.rawValue), frameSemantics=\(configuration.frameSemantics.rawValue))")
        self.cameraRect = rect
        self.depthRequested = request.depth
        self.lidarRequested = request.lidar
        self.lastLidarAt = 0
        self.lidarUnreadableLogged = false
        self.hitGridSize = max(2, min(request.hitGrid, 40))
        self.lastPoseAt = 0
        self.lastPointsAt = 0
        self.lastHitsAt = 0
        self.lastPlanesAt = 0
        self.sentPlanes = [:]
        self.refreshPlanes = false
        self.recovery = ScanTrackingRecovery(loadedMap: self.worldMapState == "loaded")
        self.unmatchedMap = nil
        self.recentPoses = []
        self.failure = nil
        self.sessionNumber = 1
        self.pendingReset = nil
        self.startAutosave()
        guard self.worldMapState == "loaded" else {
            call.resolve(self.startResult())
            return
        }
        // ARKit says it cannot use a saved map through session(_:didFailWithError:), after run() has returned. The reply
        // waits for that, for the first frame, or for the timeout, so it says what became of the map.
        self.pendingStart = call
        DispatchQueue.main.asyncAfter(deadline: .now() + mapAnswerTimeout) { [weak self] in
            guard let self = self, self.pendingStart === call else { return }
            self.answerPendingStart()
        }
    }

    /// Answers the start() that waits to say what became of its map (pendingStart), with the session as it is now.
    private func answerPendingStart() {
        guard let call = pendingStart else { return }
        pendingStart = nil
        call.resolve(startResult())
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
            self.stopLocationFeed()
            // The page asked for Core Location's heading once a second (heading()); a page that goes cannot ask it to stop, and
            // the location and compass would run until the app is closed.
            self.headingStream?.stop()
            self.endSession {}
        }
        // The reset runs on the main queue. A call from the page comes on the bridge's queue.
        if Thread.isMainThread {
            endForGonePage()
        } else {
            DispatchQueue.main.async(execute: endForGonePage)
        }
    }

    /// Ends the scan session, for stop(), for a page that has gone, for a start() with other options and for a session
    /// ARKit has failed: its events stop at once, a named Place's map is saved while the session still runs, and then
    /// tearDown() gives the camera back, removes the view and resets the state, so isScanRunning reads false. `completion`
    /// runs once that is done. A call while an end is under way joins it rather than starting another, and a call with no
    /// session only resets the state, so ending twice is harmless. It also cancels a start() still reading its map. Call
    /// on the main queue; the completion runs on it.
    private func endSession(then completion: @escaping () -> Void) {
        suspendLocation()
        sendsSessionEvents = false
        sessionEnds += 1
        // A start() still waiting to say what became of its map is answered now: the page that asked has stopped the session
        // or gone, and need not wait for the map to be saved.
        answerPendingStart()
        afterEnd.append(completion)
        guard !isEndingSession else { return }
        guard arView != nil, let name = autosaveName else {
            finishEndingSession()
            return
        }
        isEndingSession = true
        // Keep the session's map before it is paused. The reply waits for the save, so the map is not lost. An autosave
        // already running finishes first, and this save follows it (saveCurrentWorldMap).
        saveCurrentWorldMap(named: name) { _, _ in
            self.finishEndingSession()
        }
    }

    private func finishEndingSession() {
        tearDown()
        isEndingSession = false
        runAfterEnd()
    }

    /// Runs, in order, what waited for a session to be ended or started: stop() replies, and the calls afterSessionEnds
    /// held back. A call that finds the plugin busy again waits again.
    private func runAfterEnd() {
        let waiting = afterEnd
        afterEnd = []
        waiting.forEach { $0() }
    }

    /// Runs `work` now, or, while a session is being ended or started, once that is done: until then the old session is
    /// in the way, and a start() in between would be handed it and then lose it to the teardown (the page waits for its own
    /// stop for the same reason, src/ar/native.ts), or a geo view would open beside a session about to run. If the page
    /// that made `call` has gone in the meantime, `call` is rejected instead, so nothing is opened for a page that is not
    /// there to close it. Call on the main queue.
    func afterSessionEnds(_ call: CAPPluginCall, _ work: @escaping () -> Void) {
        guard isEndingSession || isStartingSession else {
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

    /// Hands the running scan's session to RoomPlan (captureRoom, ScanARPlugin+RoomPlan.swift). The scan is over: from now
    /// on none of the session's events go to the page, the camera goes back to automatic exposure and white balance, and a
    /// named Place's map is saved now and never again from this session, so the Place's map stays the scan's whatever
    /// RoomPlan does to the session. `work` gets the session once that save is done, or nil when the session has ended or is
    /// ending meanwhile. The page ends the session after the room, with stop(). Call on the main queue.
    func handOverSessionForRoom(_ work: @escaping (ARSession?) -> Void) {
        guard !isEndingSession, let session = arView?.session else {
            work(nil)
            return
        }
        sendsSessionEvents = false
        unlockCamera()
        stopAutosave()
        guard let name = autosaveName else {
            work(session)
            return
        }
        autosaveName = nil
        saveCurrentWorldMap(named: name) { error, _ in
            if let error = error {
                print("[ScanAR] room capture: the Place's map was not saved first: \(error)")
            }
            work(self.arView?.session === session && !self.isEndingSession ? session : nil)
        }
    }

    /// The way up the screen is now. A window that is not up yet reads as portrait, the only way up on an iPhone.
    private var screenOrientation: UIInterfaceOrientation {
        bridge?.webView?.window?.windowScene?.effectiveGeometry.interfaceOrientation ?? .portrait
    }

    private func fittedCameraRect(in webView: UIView, of configuration: ARConfiguration) -> CGRect {
        let safe = webView.safeAreaInsets
        return ScanCameraDock.fit(in: webView.bounds.size,
                                  aspect: frameTurn.aspect(of: configuration.videoFormat.imageResolution),
                                  top: safe.top, left: safe.left, bottom: safe.bottom, right: safe.right)
    }

    /// Fits the camera to the window again after an iPad turned or its window changed size, and tells the page where it
    /// went (`viewport`). The session keeps running in the same coordinates. Call on the main queue.
    func layoutCamera() {
        guard let view = arView, let webView = bridge?.webView, let configuration = view.session.configuration else { return }
        frameTurn = ScanFrameTurn(screen: screenOrientation)
        let rect = fittedCameraRect(in: webView, of: configuration)
        guard rect != cameraRect, rect.width > 0, rect.height > 0 else { return }
        cameraRect = rect
        view.frame = rect.offsetBy(dx: webView.frame.minX, dy: webView.frame.minY)
        if sendsSessionEvents { notifyListeners("viewport", data: viewport) }
    }

    /// Where the camera is in the web view, in points, and its shape.
    private var viewport: [String: Any] {
        let aspect = cameraRect.height > 0 ? cameraRect.width / cameraRect.height : 1
        return [
            "rect": [
                "x": Double(cameraRect.minX),
                "y": Double(cameraRect.minY),
                "width": Double(cameraRect.width),
                "height": Double(cameraRect.height),
            ],
            "cameraAspect": Double(aspect),
        ]
    }

    private func startResult() -> [String: Any] {
        var result = viewport
        if let worldMapState = worldMapState {
            result["worldMap"] = worldMapState
        }
        return result
    }

    private func tearDown() {
        // RoomPlan's screen cannot outlive the session it runs on: its call is answered now.
        endRoomCapture("The scan's session ended before the room was kept.")
        unlockCamera()
        stopAutosave()
        currentWorldRequest = nil
        unmatchedMap = nil
        autosaveName = nil
        worldMapState = nil
        pendingReset = nil
        lidarRequested = false
        guard let view = arView else { return }
        print("[ScanAR] ARSession pausing (tearDown)")
        view.session.pause()
        view.removeFromSuperview()
        arView = nil
        UIApplication.shared.isIdleTimerDisabled = savedIdleTimerDisabled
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
            // A failed session keeps its last frame until it is torn down, and that frame would read as a current one.
            if let failure = self.failure {
                call.reject("AR stopped: \(failure)")
                return
            }
            guard let frame = self.arView?.session.currentFrame else {
                call.reject("AR is not running yet. Call start() and wait for tracking.")
                return
            }
            // The page can have requested a photo just before a tracking change.
            guard self.sendsSessionEvents, self.pendingReset == nil, case .normal = frame.camera.trackingState else {
                call.reject("Tracking lost — hold still, then tap again")
                return
            }
            guard self.pendingEncodes < 2 else {
                call.reject("Capture already pending")
                return
            }
            self.pendingEncodes += 1
            let generation = self.sessionEnds
            let run = self.sessionNumber
            let image = frame.capturedImage
            // The JPEG is the frame as the screen shows it, so held upright its width is the sensor's height.
            let turn = self.frameTurn
            let sensorWidth = CVPixelBufferGetWidth(image), sensorHeight = CVPixelBufferGetHeight(image)
            let sourceWidth = turn.swapsSides ? sensorHeight : sensorWidth
            let sourceHeight = turn.swapsSides ? sensorWidth : sensorHeight
            let size = ScanARPlugin.fitted(width: sourceWidth, height: sourceHeight, longEdge: maxLongEdge)
            let lens = self.displayIntrinsics(of: frame.camera, width: size.width, height: size.height)
            let metadata: [String: Any] = [
                "timestamp": frame.timestamp,
                "width": size.width,
                "height": size.height,
                "sourceWidth": sourceWidth,
                "sourceHeight": sourceHeight,
                "quarterTurns": turn.quarterTurns,
                "transform": self.matrixArray(self.displayOrientedTransform(of: frame.camera)),
                "projection": self.matrixArray(self.projection(for: frame.camera)),
                "intrinsics": ["fx": lens.fx, "fy": lens.fy, "cx": lens.cx, "cy": lens.cy],
                "exposure": self.exposure(of: frame.camera),
            ]
            // Snapshot the values we need here. Never retain an ARFrame on a worker. Sorting
            // feature depths and rotating the depth map can take longer than the next display tick.
            let motion = self.motionSample(of: frame)
            // Only take a depth image when the session and this capture both
            // requested it. The point layer has its own independent choice.
            let sceneDepth = wantDepth && self.depthRequested ? frame.sceneDepth : nil
            let depth = sceneDepth?.depthMap
            let confidence = sceneDepth?.confidenceMap
            let depthTimestamp = frame.timestamp
            let sensor = frame.camera.imageResolution
            self.encodeQueue.async {
                let blur = motion.flatMap { self.motionBlurPixels(of: $0, focalPx: lens.fx) }
                let depthPayload = depth.flatMap {
                    self.displayDepth(from: $0, confidence: confidence, turn: turn,
                                      timestamp: depthTimestamp, sensor: sensor)
                }
                let jpeg = self.displayJPEG(from: image, turn: turn, width: size.width, height: size.height, quality: quality)?
                    .base64EncodedString()
                DispatchQueue.main.async {
                    self.pendingEncodes -= 1
                    guard generation == self.sessionEnds, run == self.sessionNumber, self.pendingReset == nil,
                          self.sendsSessionEvents, self.failure == nil else {
                        call.reject("The scan changed while capturing the frame.")
                        return
                    }
                    guard let jpeg = jpeg else {
                        self.reportDiagnostic(.cameraFailed)
                        call.reject("Could not encode the camera frame.")
                        return
                    }
                    var result = metadata
                    if let blur { result["motionBlurPx"] = blur }
                    if let depthPayload { result["depth"] = depthPayload }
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
            guard self.failure == nil, let view = self.arView, self.sendsSessionEvents, self.pendingReset == nil,
                  let camera = view.session.currentFrame?.camera, case .normal = camera.trackingState else {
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
    ///
    /// One save at a time (isSavingWorldMap): a save asked for while one runs waits for it, and then looks at the session
    /// afresh. Each runs inside a background task, so a save that the app's leaving the front interrupts gets the time to
    /// finish instead of waiting, suspended, for the app to come back; if iOS ends that time first, the atomic write leaves
    /// the file as it was.
    private func saveCurrentWorldMap(named name: String, completion: @escaping (String?, Int) -> Void) {
        guard !isSavingWorldMap else {
            savesWaiting.append { [weak self] in
                self?.saveCurrentWorldMap(named: name, completion: completion)
            }
            return
        }
        if let unmatchedMap, name.caseInsensitiveCompare(unmatchedMap) == .orderedSame {
            completion("The saved room could not be matched. Its original map is unchanged.", 0)
            return
        }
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
        isSavingWorldMap = true
        savesBegun += 1
        let number = savesBegun
        let askedAt = Date()
        let backgroundTime = BackgroundTime(named: "ScanAR world map")
        let finish: (String?, Int) -> Void = { error, bytes in
            self.isSavingWorldMap = false
            backgroundTime.end()
            completion(error, bytes)
            self.runWaitingSaves()
        }
        // The saves behind this one, and a stop() whose reply waits for its save, must not wait for ever on a map ARKit
        // never hands over (a session that has failed, say): after `saveTimeout` this save answers that it failed, and they go
        // on. A map ARKit hands over after that is still written, unless a save has begun since (writeLateWorldMap), so a
        // slow handover costs the wait and not the map. `answered` is read and set on the main queue only: ARKit does not say
        // which queue it hands the map over on, so its answer moves to the main queue first.
        var answered = false
        DispatchQueue.main.asyncAfter(deadline: .now() + saveTimeout) {
            guard !answered else { return }
            answered = true
            finish("ARKit did not hand over the world map in time.", 0)
        }
        session.getCurrentWorldMap { map, error in
            DispatchQueue.main.async {
                let seconds = Date().timeIntervalSince(askedAt)
                guard !answered else {
                    self.writeLateWorldMap(map, named: name, save: number, after: seconds)
                    return
                }
                answered = true
                guard let map = map else {
                    finish("No world map to save: \(error?.localizedDescription ?? "ARKit returned no map")", 0)
                    return
                }
                // Archive and write off the main queue, on the one queue every save writes on.
                self.worldMapQueue.async {
                    let written = ScanARPlugin.writeWorldMap(map, named: name)
                    DispatchQueue.main.async {
                        ScanARPlugin.logHandover(after: seconds, written: written)
                        finish(written.error, written.bytes)
                        self.reportDiagnostic(.saveFailed, when: written.error != nil)
                    }
                }
            }
        }
    }

    /// A map ARKit handed over after its save had stopped waiting (saveTimeout) and answered that it failed. It is written
    /// as that save would have written it, with background time of its own, unless a save has begun since: that one's map is
    /// newer. A save that begins after this queues its write behind this one on worldMapQueue, so the newer map is still the
    /// one left on disk. Call on the main queue.
    private func writeLateWorldMap(_ map: ARWorldMap?, named name: String, save number: Int, after seconds: TimeInterval) {
        guard let map = map, savesBegun == number else {
            print(String(format: "[ScanAR] world map handed over after %.1f s, not written: %@", seconds,
                         map == nil ? "ARKit gave no map" : "a newer save has begun"))
            return
        }
        let backgroundTime = BackgroundTime(named: "ScanAR late world map")
        worldMapQueue.async {
            let written = ScanARPlugin.writeWorldMap(map, named: name)
            DispatchQueue.main.async {
                ScanARPlugin.logHandover(after: seconds, written: written, late: true)
                self.reportDiagnostic(.saveFailed, when: written.error != nil)
                backgroundTime.end()
            }
        }
    }

    /// Archives `map` and writes it as the saved map under `name`, keeping the file it replaces as the `.previous` copy.
    /// Static, so it touches no state of the plugin: it runs on worldMapQueue, where every save writes and every start reads.
    /// Returns an error message, or nil and the byte count.
    private static func writeWorldMap(_ map: ARWorldMap, named name: String) -> (error: String?, bytes: Int) {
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
            return (nil, data.count)
        } catch {
            return ("Could not save the world map: \(error.localizedDescription)", 0)
        }
    }

    /// Logs how long ARKit took to hand a map over, and what became of it: how long that takes on a large Place is not
    /// measured, and the wait (saveTimeout) is a guess until it is (Checklist D row 19).
    private static func logHandover(after seconds: TimeInterval, written: (error: String?, bytes: Int), late: Bool = false) {
        let what = written.error ?? "\(written.bytes) bytes written"
        print(String(format: "[ScanAR] world map handed over in %.1f s%@: %@", seconds, late ? ", after the wait" : "", what))
    }

    /// Starts the saves that waited for the one just finished, in order, until one of them is running: one that the
    /// session refuses answers at once, and the next is tried.
    private func runWaitingSaves() {
        while !isSavingWorldMap, !savesWaiting.isEmpty {
            savesWaiting.removeFirst()()
        }
    }

    /// Time iOS gives the app to finish a save after it leaves the front. Ended once: when the save is done, or when iOS
    /// says the time is up, whichever comes first.
    private final class BackgroundTime {
        private var task = UIBackgroundTaskIdentifier.invalid

        init(named name: String) {
            task = UIApplication.shared.beginBackgroundTask(withName: name) {
                print("[ScanAR] \(name): out of background time")
                self.end()
            }
        }

        func end() {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
    }

    /// Reads the saved map under `name`, if there is one. Static, so it runs off the main queue (beginStart).
    private static func loadWorldMap(named name: String) -> WorldMapLoad {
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

    /// Autosave: every minute while the session runs, when the app is about to leave the front (willResignActive, while
    /// the session still tracks), when it goes to the background, and when ARKit is interrupted. A save that the tracking
    /// state or the mapping does not allow is skipped, and says so in the log.
    private func startAutosave() {
        stopAutosave()
        guard autosaveName != nil else { return }
        autosaveTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            self?.autosaveNow()
        }
        autosaveObservers = [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                self?.autosaveNow()
            }
        }
    }

    private func stopAutosave() {
        autosaveTimer?.invalidate()
        autosaveTimer = nil
        for observer in autosaveObservers {
            NotificationCenter.default.removeObserver(observer)
        }
        autosaveObservers = []
    }

    /// Skipped while a save runs: that one is of the same session, and moments old. (Leaving the app sends both
    /// willResignActive and didEnterBackground, and ARKit's interruption follows.)
    private func autosaveNow() {
        guard !isSavingWorldMap, let name = autosaveName else { return }
        saveCurrentWorldMap(named: name) { error, _ in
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
        let state = ScanARPlugin.describe(camera.trackingState)
        observeTracking(state)
        notifyListeners("tracking", data: ["state": state])
    }

    /// Both callbacks can see a transition. Handle it once, including when the frame arrives first.
    private func observeTracking(_ state: String) {
        guard recovery.transition(state) else { return }
        ScanARPlugin.trackingLog.notice("tracking=\(state, privacy: .public)")
        lastPoseAt = 0
        recentPoses.removeAll(keepingCapacity: true)
        if state == "normal" {
            refreshPlanes = true
            lastPlanesAt = 0
        } else {
            // A lock metered in a brighter room can itself prevent ARKit from finding features.
            // Cancel even a pending lock so it takes a new full second of tracking to lock again.
            unlockCamera()
        }
    }

    /// ARKit has stopped the session: "On failure the session will be paused" (ARSessionObserver). A saved map it cannot
    /// use is the one failure the session comes back from: it runs again without the map (restartWithoutMap). Any other
    /// ends the scan. The page hears tracking `notAvailable` and then `failed`, with ARKit's error code (tellFailure), and
    /// the session ends as stop() ends it. A named Place's map is saved first only when the failure leaves the map worth
    /// keeping (keepsMap) and the last frame was tracking normally with the room mapped (saveCurrentWorldMap), so a
    /// failing session never writes over a good map. captureFrame() refuses with the reason until the next start().
    public func session(_ session: ARSession, didFailWithError error: Error) {
        guard session === arView?.session else { return }
        unlockCamera()
        let code = (error as? ARError)?.code
        if code == .invalidWorldMap, worldMapState == "loaded",
           let configuration = session.configuration?.copy() as? ARWorldTrackingConfiguration {
            restartWithoutMap(session, configuration)
            return
        }
        failure = error.localizedDescription
        if !ScanARPlugin.keepsMap(after: code) {
            autosaveName = nil
        }
        answerPendingStart()
        tellFailure(error as NSError)
        endSession {}
    }

    /// Whether a session that failed with `code` may still save its map. Not when tracking itself failed, nor when the
    /// failure is the saved map: that map does not describe the room as it is.
    private static func keepsMap(after code: ARError.Code?) -> Bool {
        return code != .worldTrackingFailed && code != .invalidWorldMap
    }

    /// Tells the page the session failed: no more poses are coming, and why. Sent only while the session's events go to
    /// the page; a session already ending ends without a word.
    private func tellFailure(_ error: NSError) {
        guard sendsSessionEvents else { return }
        notifyListeners("tracking", data: ["state": "notAvailable"])
        notifyListeners("failed", data: ["code": error.code, "domain": error.domain, "message": error.localizedDescription])
        // Permission choices, interruptions and successful recovery from a stale map aren't faults.
        switch (error as? ARError)?.code {
        case .sensorFailed, .highResolutionFrameCaptureFailed: reportDiagnostic(.cameraFailed)
        case .worldTrackingFailed, .invalidWorldMap: reportDiagnostic(.trackingFailed)
        default: break
        }
    }

    /// Both invalidWorldMap and initial relocalization timeout start a fresh frame. Only the timeout needs
    /// to suppress autosave explicitly, since a map that failed to match may still be usable next visit.
    /// A start() still waiting is told `rejected`. The first frame of the new run sends `reset`.
    private func restartWithoutMap(_ session: ARSession, _ configuration: ARWorldTrackingConfiguration) {
        configuration.initialWorldMap = nil
        worldMapState = "rejected"
        recovery = ScanTrackingRecovery()
        recentPoses = []
        pendingReset = "worldMapRejected"
        session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
        answerPendingStart()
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
        observeTracking("notAvailable")
        notifyListeners("tracking", data: ["state": "notAvailable"])
    }

    /// ARKit resumes by itself: "it continues tracking from its last known state". The next pose event carries the
    /// tracking state, as after any other change. A session that restarts in a new frame says so from its first frame
    /// (sessionShouldAttemptRelocalization), so nothing is sent from here.
    public func sessionInterruptionEnded(_ session: ARSession) {
        print("[ScanAR] interruption ended; \(autosaveName != nil ? "relocalizing into the Place's map" : "the session restarts")")
    }

    /// True for a named Place: ARKit keeps relocalizing into the session's map, which began as the Place's saved map, so
    /// the scan stays in the Place's coordinates. Apple: if the person does not go back, "the app stays in relocalizing
    /// state indefinitely", and stopping and starting the scan again starts from the saved map. False for any other
    /// session: "the session restarts immediately" in a new frame, rather than after ARKit's default few seconds, and the
    /// first frame of the restart sends `reset` before its pose.
    public func sessionShouldAttemptRelocalization(_ session: ARSession) -> Bool {
        guard session === arView?.session else { return false }
        if autosaveName != nil { return true }
        pendingReset = "interruption"
        return false
    }

    public func session(_ session: ARSession, didUpdate frame: ARFrame) {
        // A session being ended sends nothing more, and its map is read from the session, not from these frames. A frame of a
        // session already torn down feeds neither the pose history, nor the exposure lock, nor the planes sent.
        guard sendsSessionEvents, session === arView?.session else { return }
        let now = frame.timestamp
        let state = ScanARPlugin.describe(frame.camera.trackingState)
        observeTracking(state)
        // An initialWorldMap can be readable yet fail to match indefinitely. Never infer a timeout
        // from wall time or restart after tracking has already succeeded, even for a single callback.
        if worldMapState == "loaded", pendingReset == nil, roomCapture == nil, !isSavingWorldMap,
           case .limited(.relocalizing) = frame.camera.trackingState,
           let current = session.currentFrame, case .limited(.relocalizing) = current.camera.trackingState,
           recovery.startupTimedOut(at: now),
           let configuration = session.configuration?.copy() as? ARWorldTrackingConfiguration {
            ScanARPlugin.trackingLog.notice("recovery=unmatchedStartupMap")
            stopAutosave()
            unmatchedMap = currentWorldRequest
            autosaveName = nil
            restartWithoutMap(session, configuration)
            return
        }
        // ARKit has not refused the saved map by the session's first frame: the start() that waits for that answers. A
        // refusal after it reaches the page as `reset`, below.
        answerPendingStart()
        // The first frame of a session ARKit started again in a new frame: the page starts a new epoch on it, before this
        // frame's pose, which is sent whatever the cadence, so the new epoch begins with a pose of its own.
        if let reason = pendingReset {
            pendingReset = nil
            sessionNumber += 1
            var reset: [String: Any] = ["timestamp": now, "session": sessionNumber, "reason": reason]
            if worldMapState == "rejected" { reset["worldMap"] = "rejected" }
            notifyListeners("reset", data: reset)
            lastPoseAt = 0
        }
        // Turning an iPad right over changes no size, so nothing lays the window out again.
        if frameTurn.screen != screenOrientation { layoutCamera() }
        // Measure delivery delay on ARKit's own clock, without comparing camera and web clocks.
        let latest = session.currentFrame?.timestamp ?? now
        var sentPose = false
        if ScanTrackingRecovery.poseDue(now, after: lastPoseAt) {
            lastPoseAt = now
            sentPose = true
            notifyListeners("pose", data: [
                "timestamp": now,
                "transform": matrixArray(displayOrientedTransform(of: frame.camera)),
                "projection": matrixArray(projection(for: frame.camera)),
                "tracking": state,
                "ageMs": max(0, latest - now) * 1000,
                // The same however the screen turns, so the page can tell a turned screen from tracking that slipped.
                "sensorRotation": ScanARPlugin.quaternion(of: frame.camera.transform),
            ])
        }
        // Report degraded poses for guidance, without launching a grid of 400 estimated-plane
        // casts or sending feature points while ARKit is looking for the room.
        guard case .normal = frame.camera.trackingState else { return }
        recentPoses.append((now, displayOrientedTransform(of: frame.camera)))
        if recentPoses.count > 2 { recentPoses.removeFirst(recentPoses.count - 2) }
        // Keep metering and room planes running even when ARKit is consistently ahead of the
        // delegate. Point and LiDAR batches stay paired with their own pose at a reduced rate.
        guard sentPose else { return }
        updateCameraLock(for: frame)
        let live = ScanTrackingRecovery.canCast(now, latest: latest)
        if now - lastPointsAt >= ScanTrackingRecovery.batchInterval(pointsInterval, live: live), let cloud = frame.rawFeaturePoints {
            lastPointsAt = now
            notifyListeners("points", data: ["timestamp": now, "points": flatPoints(cloud.points)])
        }
        if live, now - lastHitsAt >= hitsInterval, !isCastingHitGrid {
            lastHitsAt = now
            castHitGrid(from: frame, in: session)
        }
        // The page finds the new epoch from the recovered pose. Send planes after it.
        if sentPose, now - lastPlanesAt >= planesInterval, case .normal = frame.camera.trackingState {
            lastPlanesAt = now
            sendPlanes(frame.anchors, timestamp: now)
        }
        // The LiDAR layer: a batch of the scanner's depth points about twice a second, and only while ARKit tracks well, since a
        // point is placed by the pose of the frame it was read in. Only on a frame whose pose was just sent: the page learns that
        // tracking came back in a new frame from the pose, and files a batch under the epoch of the poses it has seen, so a batch sent
        // ahead of its pose could land in the epoch before the jump. Read here, on the main queue, from the frame ARKit is handing
        // over, so no frame is held (ARKit stops delivering frames while they are): a batch is a few thousand pixels, milliseconds at most.
        if lidarRequested, sentPose, now - lastLidarAt >= ScanTrackingRecovery.batchInterval(lidarInterval, live: live),
           case .normal = frame.camera.trackingState {
            lastLidarAt = now
            sendLidar(from: frame)
        }
    }

    // MARK: - Planes

    /// Send the current frame's planes after recovery and on change. Repeat a stationary snapshot
    /// every two seconds because the page can detect a frame jump without an ARKit state change.
    /// A plane ARKit no longer holds (merged into another) is named in `subsumed` once.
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
        if !entries.isEmpty && recovery.refreshDue(at: timestamp) { refreshPlanes = true }
        if gone.isEmpty && !changed && !refreshPlanes { return }
        refreshPlanes = false
        recovery.sent(at: timestamp)
        let floor: ScanTrackingRecovery.Floor
        if entries.contains(where: { ($0["semantic"] as? String) == "floor" }) {
            floor = .classified
        } else if entries.contains(where: { ($0["type"] as? String) == "HORIZONTAL_UPWARD_FACING" && $0["semantic"] == nil }) {
            floor = .candidate
        } else {
            floor = .absent
        }
        if recovery.floorChanged(floor) {
            ScanARPlugin.trackingLog.notice("floor=\(floor.rawValue, privacy: .public)")
        }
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

    /// The pinhole of the displayed image in the pixels of a `width` x `height` JPEG of it. `camera.intrinsics` describes
    /// the sensor image (landscape, `imageResolution`), so they turn with it (ScanFrameTurn).
    private func displayIntrinsics(of camera: ARCamera, width: Int, height: Int) -> ScanFrameTurn.Lens {
        let k = camera.intrinsics
        return frameTurn.lens(
            .init(fx: Double(k[0][0]), fy: Double(k[1][1]), cx: Double(k[2][0]), cy: Double(k[2][1])),
            sensor: camera.imageResolution, width: width, height: height)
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

    private struct MotionSample {
        let before, now: simd_float4x4
        let elapsed: Float
        let exposure: Double
        let points: [SIMD3<Float>]
    }

    private func motionSample(of frame: ARFrame) -> MotionSample? {
        guard let before = recentPoses.last(where: { $0.timestamp < frame.timestamp }),
              frame.timestamp - before.timestamp <= motionWindow else { return nil }
        return MotionSample(before: before.transform, now: displayOrientedTransform(of: frame.camera),
                            elapsed: Float(frame.timestamp - before.timestamp), exposure: frame.camera.exposureDuration,
                            points: frame.rawFeaturePoints?.points ?? [])
    }

    /// The scan's motion blur in pixels at the requested resolution. Estimate the pitch and yaw
    /// and sideways movement at median feature depth over the exposure on the encoder queue.
    private func motionBlurPixels(of sample: MotionSample, focalPx: Double) -> Double? {
        let now = sample.now
        let before = sample.before
        let dt = sample.elapsed
        let r0 = ScanARPlugin.rotation(of: before)
        let r1 = ScanARPlugin.rotation(of: now)
        // The turn from the earlier camera to this one, in camera axes.
        let turn = simd_quatf(r0.transpose * r1)
        let angle = turn.angle > .pi ? turn.angle - 2 * .pi : turn.angle
        let omega = abs(angle) > 1e-6 ? turn.axis * (angle / dt) : SIMD3<Float>(repeating: 0)
        let moved = SIMD3<Float>(
            now.columns.3.x - before.columns.3.x,
            now.columns.3.y - before.columns.3.y,
            now.columns.3.z - before.columns.3.z) / dt
        let velocity = r1.transpose * moved
        let depth = medianDepth(of: sample.points, from: now) ?? blurDepthWithoutPoints
        let turning = simd_length(SIMD2<Float>(omega.x, omega.y))
        let sliding = simd_length(SIMD2<Float>(velocity.x, velocity.y)) / depth
        let blur = focalPx * sample.exposure * Double(turning + sliding)
        return blur.isFinite ? blur : nil
    }

    /// The median depth, along the view axis, of the feature points in front of the camera. Nil without any.
    private func medianDepth(of points: [SIMD3<Float>], from cameraToWorld: simd_float4x4) -> Float? {
        guard !points.isEmpty else { return nil }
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

    private func projection(for camera: ARCamera) -> simd_float4x4 {
        let size = cameraRect.size
        return camera.projectionMatrix(for: frameTurn.screen, viewportSize: size, zNear: nearM, zFar: farM)
    }

    /// The camera-to-world transform in the display's orientation, the one the projection and the JPEG are in: the
    /// inverse of the view matrix for the way up the screen is. `camera.transform` is the sensor's, a quarter turn about
    /// the view axis from portrait's. Same position, so a distance can still read `camera.transform`.
    private func displayOrientedTransform(of camera: ARCamera) -> simd_float4x4 {
        return simd_inverse(camera.viewMatrix(for: frameTurn.screen))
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
        out.reserveCapacity(((points.count + step - 1) / step) * 3)
        var index = 0
        while index < points.count {
            let p = points[index]
            out.append(Double(p.x))
            out.append(Double(p.y))
            out.append(Double(p.z))
            index += step
        }
        return out
    }

    /// The camera frame turned the way the screen shows it, at `width` x `height`, as a JPEG: resized (Lanczos) when that is smaller
    /// than the frame, and encoded once.
    private func displayJPEG(from buffer: CVPixelBuffer, turn: ScanFrameTurn, width: Int, height: Int, quality: CGFloat) -> Data? {
        var image = CIImage(cvPixelBuffer: buffer).oriented(turn.image)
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

    /// The depth map in metres, turned like the JPEG, as Float32 little-endian, row-major.
    private func displayDepth(from buffer: CVPixelBuffer, confidence: CVPixelBuffer?, turn: ScanFrameTurn,
                              timestamp: TimeInterval, sensor: CGSize) -> [String: Any]? {
        guard CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_DepthFloat32 else { return nil }
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        guard stride >= width * MemoryLayout<Float32>.size else { return nil }
        var match: [String: Any] = [
            "timestamp": timestamp, "quarterTurns": turn.quarterTurns, "fullFrame": true,
            "sensorWidth": Int(sensor.width), "sensorHeight": Int(sensor.height),
        ]
        if let confidence {
            guard CVPixelBufferGetPixelFormatType(confidence) == kCVPixelFormatType_OneComponent8,
                  CVPixelBufferGetWidth(confidence) == width, CVPixelBufferGetHeight(confidence) == height,
                  CVPixelBufferGetBytesPerRow(confidence) >= width,
                  CVPixelBufferLockBaseAddress(confidence, .readOnly) == kCVReturnSuccess else { return nil }
            defer { CVPixelBufferUnlockBaseAddress(confidence, .readOnly) }
            guard let pixels = CVPixelBufferGetBaseAddress(confidence) else { return nil }
            let rowBytes = CVPixelBufferGetBytesPerRow(confidence)
            var levels = Data(count: width * height)
            levels.withUnsafeMutableBytes { raw in
                let destination = raw.bindMemory(to: UInt8.self)
                for row in 0..<height {
                    let source = (pixels + row * rowBytes).assumingMemoryBound(to: UInt8.self)
                    for column in 0..<width {
                        destination[turn.index(ofColumn: column, row: row, width: width, height: height)] = source[column]
                    }
                }
            }
            match["confidenceBase64"] = levels.base64EncodedString()
        }
        var out = Data(count: width * height * MemoryLayout<Float32>.size)
        out.withUnsafeMutableBytes { raw in
            let destination = raw.bindMemory(to: Float32.self)
            for row in 0..<height {
                let source = (base + row * stride).assumingMemoryBound(to: Float32.self)
                for column in 0..<width {
                    destination[turn.index(ofColumn: column, row: row, width: width, height: height)] = source[column]
                }
            }
        }
        return [
            "width": turn.swapsSides ? height : width,
            "height": turn.swapsSides ? width : height,
            "metersBase64": out.base64EncodedString(),
            "alignment": match,
        ]
    }

    /// A raycast from a normalised point of the camera rect. Estimated planes answer where no plane is
    /// detected yet, which is what the overlay needs to place a point on a surface. The view casts the ray
    /// from its camera through the point, and its session answers the query.
    private func sample(atNormalized x: CGFloat, _ y: CGFloat, in view: ARView, from camera: ARCamera) -> [String: Any] {
        let point = CGPoint(x: view.bounds.width * x, y: view.bounds.height * y)
        let eye = camera.transform.columns.3
        return ScanARPlugin.hitSample(
            view.raycast(from: point, allowing: .estimatedPlane, alignment: .any).first,
            from: SIMD3<Float>(eye.x, eye.y, eye.z))
    }

    /// One hit sample as the page reads it (NativeHitSample): where the ray met a surface, the surface's rotation, and
    /// its distance from the camera; `hit` false when the ray met none.
    private static func hitSample(_ hit: ARRaycastResult?, from cameraPosition: SIMD3<Float>) -> [String: Any] {
        guard let hit = hit else {
            return ["hit": false]
        }
        let column = hit.worldTransform.columns.3
        let position = SIMD3<Float>(column.x, column.y, column.z)
        let distance = simd_distance(position, cameraPosition)
        return [
            "hit": true,
            "position": [Double(position.x), Double(position.y), Double(position.z)],
            "rotation": ScanARPlugin.quaternion(of: hit.worldTransform),
            "distance": Double(distance),
        ]
    }

    /// The `hits` event is a row-major grid over the camera rect. Snapshot the camera on the main
    /// queue, then construct and cast each ray on hitQueue. Only one grid may be in flight.
    ///
    /// Each cell's ray goes from the camera through the centre of that cell of the overlay as the page draws it: the point
    /// the pose event's projection and transform put there (an NDC depth of 0.5, in front of the camera whatever depth range
    /// the projection uses). So the grid is in the page's own geometry, with no image orientation to get right.
    private func castHitGrid(from frame: ARFrame, in session: ARSession) {
        let cols = hitGridSize
        let rows = hitGridSize
        let timestamp = frame.timestamp
        let number = sessionNumber
        let cameraToWorld = displayOrientedTransform(of: frame.camera)
        let clipToCamera = simd_inverse(projection(for: frame.camera))
        let eye = cameraToWorld.columns.3
        let cameraPosition = SIMD3<Float>(eye.x, eye.y, eye.z)
        isCastingHitGrid = true
        hitQueue.async {
            var samples: [[String: Any]] = []
            samples.reserveCapacity(cols * rows)
            for row in 0..<rows {
                for col in 0..<cols {
                    let x = (Float(col) + 0.5) / Float(cols)
                    let y = (Float(row) + 0.5) / Float(rows)
                    let inCamera = clipToCamera * SIMD4<Float>(2 * x - 1, 1 - 2 * y, 0.5, 1)
                    let through = cameraToWorld * SIMD4<Float>(inCamera.x / inCamera.w, inCamera.y / inCamera.w, inCamera.z / inCamera.w, 1)
                    let direction = simd_normalize(SIMD3<Float>(through.x, through.y, through.z) - cameraPosition)
                    let query = ARRaycastQuery(origin: cameraPosition, direction: direction, allowing: .estimatedPlane, alignment: .any)
                    samples.append(ScanARPlugin.hitSample(session.raycast(query).first, from: cameraPosition))
                }
            }
            DispatchQueue.main.async { [samples] in
                self.isCastingHitGrid = false
                guard self.sendsSessionEvents, session === self.arView?.session, number == self.sessionNumber else { return }
                guard self.pendingReset == nil, let latest = session.currentFrame, case .normal = latest.camera.trackingState,
                      latest.timestamp >= timestamp, latest.timestamp - timestamp <= self.hitsInterval else { return }
                self.notifyListeners("hits", data: ["timestamp": timestamp, "cols": cols, "rows": rows, "samples": samples])
            }
        }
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

// MARK: - Heading (G31)

/// Core Location's heading, for the page's compass (src/geo/native-heading.ts, G31). WebKit's `webkitCompassHeading` is the
/// heading from magnetic north. Core Location also gives `trueHeading`, from true north, once it has a location to work the
/// declination out from. The page asks for it once a second while it tracks its location, and uses it while it is valid.
extension ScanARPlugin {
    /// Answers Core Location's latest heading: `{ available: true, trueHeading, magneticHeading, headingAccuracy, timestamp }`
    /// with CLHeading's numbers as they are (trueHeading is below 0 while Core Location has no location, headingAccuracy is
    /// below 0 when the heading is not valid), or `{ available: false }` before the first one. A call starts Core Location's
    /// heading and location updates once the app has location permission. It never asks for it (the page's own geolocation
    /// prompt does), so a call before the permission starts nothing and a later one starts them. `{ stop: true }` stops them
    /// until the next call.
    @objc func heading(_ call: CAPPluginCall) {
        let stop = call.getBool("stop") ?? false
        DispatchQueue.main.async {
            if stop || UIApplication.shared.applicationState != .active {
                self.headingStream?.stop()
                call.resolve(["available": false])
                return
            }
            let stream = self.headingStream ?? HeadingStream()
            self.headingStream = stream
            stream.startIfAllowed()
            guard let latest = stream.latest else {
                call.resolve(["available": false])
                return
            }
            call.resolve([
                "available": true,
                "trueHeading": latest.trueHeading,
                "magneticHeading": latest.magneticHeading,
                "headingAccuracy": latest.headingAccuracy,
                "timestamp": latest.timestamp.timeIntervalSince1970 * 1000,
            ])
        }
    }
}

/// Core Location's heading, and the location updates `trueHeading` needs, for heading(). Made and used on the main queue
/// only: a location manager calls its delegate on the run loop of the thread it was made on.
final class HeadingStream: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var running = false
    /// The latest heading Core Location gave while running. Nil before the first one, and after stop().
    private(set) var latest: CLHeading?

    override init() {
        super.init()
        manager.delegate = self
        // A degree is finer than the compass is good for, and the declination needs no more than a town's worth of location.
        manager.headingFilter = 1
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
    }

    /// Starts the updates when the phone has a compass and the app may use its location. Asks for nothing.
    func startIfAllowed() {
        guard !running, CLLocationManager.headingAvailable() else { return }
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            running = true
            manager.startUpdatingLocation()
            manager.startUpdatingHeading()
        default:
            return
        }
    }

    func stop() {
        guard running else { return }
        running = false
        latest = nil
        manager.stopUpdatingHeading()
        manager.stopUpdatingLocation()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
        guard running else { return }
        latest = newHeading
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            return
        default:
            stop()
        }
    }
}

/// How the sensor's image, which is landscape with the home button side on the right, turns to stand upright on the
/// screen. An iPhone is always portrait. An iPad can be any way up. mobile/ios/Tests/ScanFrameTurnTests.swift runs the
/// arithmetic without a camera.
enum ScanFrameTurn: CaseIterable {
    /// Portrait: a quarter turn clockwise.
    case clockwise
    /// Portrait upside down: a quarter turn the other way.
    case counterclockwise
    /// Landscape with the home button side on the right: as the sensor has it.
    case none
    /// Landscape the other way up.
    case half

    struct Lens: Equatable {
        var fx, fy, cx, cy: Double
    }

    var quarterTurns: Int {
        switch self {
        case .none: return 0
        case .clockwise: return 1
        case .half: return 2
        case .counterclockwise: return 3
        }
    }

    var swapsSides: Bool { self == .clockwise || self == .counterclockwise }

    /// Width over height of the turned image.
    func aspect(of sensor: CGSize) -> CGFloat {
        guard sensor.width > 0, sensor.height > 0 else { return swapsSides ? 0.75 : 4 / 3 }
        return swapsSides ? sensor.height / sensor.width : sensor.width / sensor.height
    }

    /// The sensor's pinhole in the pixels of a `width` x `height` image turned this way: the focal lengths swap with the
    /// sides, the principal point turns with the picture, and all four scale.
    func lens(_ k: Lens, sensor: CGSize, width: Int, height: Int) -> Lens {
        let w = Double(sensor.width), h = Double(sensor.height)
        let turned: Lens
        switch self {
        case .clockwise: turned = Lens(fx: k.fy, fy: k.fx, cx: h - k.cy, cy: k.cx)
        case .counterclockwise: turned = Lens(fx: k.fy, fy: k.fx, cx: k.cy, cy: w - k.cx)
        case .none: turned = k
        case .half: turned = Lens(fx: k.fx, fy: k.fy, cx: w - k.cx, cy: h - k.cy)
        }
        let sx = Double(width) / (swapsSides ? h : w), sy = Double(height) / (swapsSides ? w : h)
        return Lens(fx: turned.fx * sx, fy: turned.fy * sy, cx: turned.cx * sx, cy: turned.cy * sy)
    }

    /// Where a pixel of a `width` x `height` sensor map lands in the turned map, row-major.
    func index(ofColumn column: Int, row: Int, width: Int, height: Int) -> Int {
        switch self {
        case .clockwise: return column * height + (height - 1 - row)
        case .counterclockwise: return (width - 1 - column) * height + row
        case .none: return row * width + column
        case .half: return (height - 1 - row) * width + (width - 1 - column)
        }
    }
}

extension ScanFrameTurn {
    init(screen: UIInterfaceOrientation) {
        switch screen {
        case .portraitUpsideDown: self = .counterclockwise
        case .landscapeRight: self = .none
        case .landscapeLeft: self = .half
        default: self = .clockwise
        }
    }

    var screen: UIInterfaceOrientation {
        switch self {
        case .clockwise: return .portrait
        case .counterclockwise: return .portraitUpsideDown
        case .none: return .landscapeRight
        case .half: return .landscapeLeft
        }
    }

    var image: CGImagePropertyOrientation {
        switch self {
        case .clockwise: return .right
        case .counterclockwise: return .left
        case .none: return .up
        case .half: return .down
        }
    }
}

/// Fit the whole camera above or beside the controls. Keep this in web-view points so ARView,
/// projection, hit testing and the overlay all use the same rectangle. See ScanARRules.cameraRect.
enum ScanCameraDock {
    static func fit(in size: CGSize, aspect: CGFloat, top: CGFloat, left: CGFloat,
                    bottom: CGFloat, right: CGFloat) -> CGRect {
        guard aspect > 0, size.width > 0, size.height > 0 else { return .zero }
        let portrait = size.width <= size.height
        let trailing = portrait ? right : min(size.width * 0.46, (size.height < 520 ? 292 : 260) + right)
        let lower = portrait ? min(size.height * 0.45, 220 + bottom) : bottom
        let availableWidth = max(0, size.width - left - trailing)
        let availableHeight = max(0, size.height - top - lower)
        let height = min(availableHeight, availableWidth / aspect)
        let width = height * aspect
        return CGRect(
            x: left + (portrait ? (availableWidth - width) / 2 : 0),
            y: top + (portrait ? 0 : (availableHeight - height) / 2),
            width: width, height: height
        )
    }
}

/// State shared by the camera and frame delegate callbacks. Uses frame time only and never retains
/// ARFrames, anchors, or positions. The standalone iOS harness exercises it without a camera.
struct ScanTrackingRecovery {
    // Use the camera clock, allowing 1 ms of jitter at 60 Hz. An exact 1/60 threshold
    // drops alternating frames when a nominal 60 Hz camera reports slightly shorter intervals.
    static func poseDue(_ now: Double, after previous: Double) -> Bool {
        now > previous && (previous == 0 || now - previous >= 1.0 / 60.0 - 0.001)
    }

    static func canCast(_ now: Double, latest: Double) -> Bool {
        latest >= now && latest - now <= 1.0 / 30.0 + 0.001
    }

    static func batchInterval(_ requested: Double, live: Bool) -> Double {
        live ? requested : max(1, requested)
    }

    enum Floor: String { case classified, candidate, absent }

    private var initialMap: Bool
    private var state: String?
    private var relocalizingSince: Double?
    private var lastFrame: Double?
    private var lastSent: Double?
    private var floor: Floor?

    init(loadedMap: Bool = false) {
        initialMap = loadedMap
    }

    mutating func transition(_ next: String) -> Bool {
        guard next != state else { return false }
        state = next
        if next == "normal" { initialMap = false }
        relocalizingSince = nil
        lastFrame = nil
        lastSent = nil
        return true
    }

    mutating func startupTimedOut(at now: Double) -> Bool {
        guard initialMap, state == "limited.relocalizing" else { return false }
        // A pause in camera delivery, a clock reset or an interruption starts a new wait.
        if let previous = lastFrame, now < previous || now - previous > 0.5 {
            relocalizingSince = nil
        }
        lastFrame = now
        guard let start = relocalizingSince else {
            relocalizingSince = now
            return false
        }
        guard now - start >= 12 else { return false }
        initialMap = false
        return true
    }

    func refreshDue(at now: Double) -> Bool {
        state == "normal" && (lastSent.map { now - $0 >= 2 } ?? true)
    }

    mutating func sent(at now: Double) { lastSent = now }

    mutating func floorChanged(_ next: Floor) -> Bool {
        guard floor != next else { return false }
        floor = next
        return true
    }
}
