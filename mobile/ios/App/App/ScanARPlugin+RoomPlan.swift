import ARKit
import Capacitor
import RoomPlan
import UIKit
import simd

/// RoomPlan's room of a scan, taken unless the person turned Room outline off in the scanner's More sheet (src/main.ts). On
/// an iPhone or iPad with LiDAR, when the person saves the scan, the page calls captureRoom() first. Apple's RoomPlan screen
/// (RoomCaptureView) opens full screen on the scan's own ARKit session, the person walks the room's walls with it and taps
/// Done, or Skip. The room goes back to the page, which puts it in the scan's room scene
/// (src/ar/room-plan-scene.ts) and sends it up with the scan as the upload's `roomPlan` part (src/export/gltf.ts). Nothing
/// here runs unless the page asks, so a scan made without it is what it always was.
///
/// The scan is over by then. Before RoomPlan has the session (handOverSessionForRoom, in ScanARPlugin.swift), the session's
/// events stop, exposure goes back to automatic, and a named Place's map is saved and not saved again from this session, so
/// the Place's map is the scan's whatever RoomPlan does to the session. The page ends the session once the room is answered
/// (src/ar/native.ts, captureRoom).
///
/// The frame. RoomPlan runs on the scan's own session (`RoomCaptureView(frame:arSession:)`, iOS 17), so its surfaces'
/// transforms are in that session's world, the frame of the scan's poses, as long as RoomPlan does not start tracking again.
/// RoomPlan's interface says neither way. So an anchor goes into the session before RoomPlan runs, and tracking is watched
/// while it runs (RoomFrameCheck): the room says `frame: "scan"` only when the anchor is still there, where it was put, and
/// tracking never went back to initializing. Otherwise it says `"unverified"`, and no transform between the room and the
/// scan is known. Checklist D row 23 in docs/testing/DEVICE_TESTING.md checks it on a phone.
///
/// What is kept of RoomPlan's room: the walls, doors, windows, openings and floors, each with its identifier, dimensions,
/// transform, confidence, parent wall and polygon corners as RoomPlan gives them, the furniture as boxes with RoomPlan's
/// category, and the version of RoomPlan's data. The shape is RoomPlanRoom (src/world/types.ts), read by
/// src/world/room-plan.ts. The page makes the furniture into the scan's own things (ADR 0001), so there is one list of them.
/// The room stays in memory until the page has it; nothing is written on the phone.
extension ScanARPlugin {
    /// Whether RoomPlan runs on this device: an iPhone or iPad with LiDAR. False on the Simulator.
    static var canCaptureRooms: Bool { RoomCaptureSession.isSupported }

    /// Opens RoomPlan's screen on the running scan's session. Resolves `{ room }` once RoomPlan has built the room,
    /// `{ room, stopped }` with the room as far as it got when RoomPlan stopped or never finished it, and `stopped` the
    /// reason, and `{ cancelled: true }` when the person skips. Rejects when RoomPlan cannot run here, no scan is running,
    /// something is shown over the app, RoomPlan stops before it has a wall, or the session ends first. The call is answered once, however it ends.
    @objc func captureRoom(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard ScanARPlugin.canCaptureRooms else {
                call.reject("RoomPlan needs an iPhone or iPad with LiDAR.")
                return
            }
            guard self.roomCapture == nil else {
                call.reject("The room capture is already open.")
                return
            }
            guard self.isScanRunning else {
                call.reject("RoomPlan runs on the scan's ARKit session: start a scan first.")
                return
            }
            // UIKit would refuse to present over another screen, and never say so.
            guard let presenter = self.bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("Close what is open over the app before capturing the room.")
                return
            }
            self.handOverSessionForRoom { session in
                guard let session = session else {
                    call.reject("The scan ended before its room could be captured.")
                    return
                }
                // The map's save took a moment, in which something else may have opened.
                guard self.roomCapture == nil, presenter.presentedViewController == nil else {
                    call.reject("Close what is open over the app before capturing the room.")
                    return
                }
                self.presentRoomCapture(on: session, from: presenter, answering: call)
            }
        }
    }

    /// Closes RoomPlan's screen, if it is open, because the session it runs on is ending (tearDown). Its call is rejected
    /// with `reason`. Call on the main queue.
    func endRoomCapture(_ reason: String) {
        (roomCapture as? RoomCaptureController)?.end(.sessionEnded(reason))
    }

    private func presentRoomCapture(on session: ARSession, from presenter: UIViewController, answering call: CAPPluginCall) {
        let check = RoomFrameCheck(session: session)
        let controller = RoomCaptureController(session: session) { [weak self] outcome in
            self?.roomCapture = nil
            let frame = check.finish()
            switch outcome {
            case .kept(let room):
                call.resolve(["room": ScanARPlugin.roomObject(room, frame: frame)])
            case .unfinished(let room, let reason):
                self?.reportDiagnostic(.roomFailed)
                call.resolve(["room": ScanARPlugin.roomObject(room, frame: frame), "stopped": reason])
            case .cancelled:
                call.resolve(["cancelled": true])
            case .sessionEnded(let reason):
                call.reject(reason)
            case .failed(let reason):
                self?.reportDiagnostic(.roomFailed)
                call.reject(reason)
            }
        }
        controller.modalPresentationStyle = .fullScreen
        roomCapture = controller
        presenter.present(controller, animated: true)
        // UIKit sets presentedViewController as it takes a presentation. Without it nothing was shown (as openGeoView finds);
        // a screen UIKit shows later all the same closes itself (RoomCaptureController.viewDidAppear).
        if presenter.presentedViewController !== controller {
            controller.end(.failed("RoomPlan's screen could not be shown over the app."))
        }
    }

    /// The room as the page reads it (RoomPlanRoom in src/world/types.ts). Version 1 of that shape.
    static func roomObject(_ room: CapturedRoom, frame: String) -> [String: Any] {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        return [
            "version": 1,
            "source": "roomplan",
            "roomPlanVersion": room.version,
            "osVersion": "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)",
            "capturedAt": ISO8601DateFormatter().string(from: Date()),
            "frame": frame,
            "walls": room.walls.map(surfaceObject),
            "doors": room.doors.map(surfaceObject),
            "windows": room.windows.map(surfaceObject),
            "openings": room.openings.map(surfaceObject),
            "floors": room.floors.map(surfaceObject),
            "objects": room.objects.map(furnitureObject),
        ]
    }

    /// One piece of furniture: its box, and what RoomPlan takes it for.
    private static func furnitureObject(_ object: CapturedRoom.Object) -> [String: Any] {
        let size = object.dimensions
        return [
            "id": object.identifier.uuidString.lowercased(),
            "category": categoryName(object.category),
            "dimensions": [Double(size.x), Double(size.y), Double(size.z)],
            "transform": numbers(object.transform),
            "confidence": confidenceName(object.confidence),
        ]
    }

    /// Column-major, as the pose events' are.
    private static func numbers(_ m: simd_float4x4) -> [Double] {
        [m.columns.0, m.columns.1, m.columns.2, m.columns.3].flatMap {
            [Double($0.x), Double($0.y), Double($0.z), Double($0.w)]
        }
    }

    private static func categoryName(_ category: CapturedRoom.Object.Category) -> String {
        switch category {
        case .storage: return "storage"
        case .refrigerator: return "refrigerator"
        case .stove: return "stove"
        case .bed: return "bed"
        case .sink: return "sink"
        case .washerDryer: return "washerDryer"
        case .toilet: return "toilet"
        case .bathtub: return "bathtub"
        case .oven: return "oven"
        case .dishwasher: return "dishwasher"
        case .table: return "table"
        case .sofa: return "sofa"
        case .chair: return "chair"
        case .fireplace: return "fireplace"
        case .television: return "television"
        case .stairs: return "stairs"
        @unknown default: return "object"
        }
    }

    /// One surface, as RoomPlan gives it.
    private static func surfaceObject(_ surface: CapturedRoom.Surface) -> [String: Any] {
        let size = surface.dimensions
        var object: [String: Any] = [
            "id": surface.identifier.uuidString.lowercased(),
            "dimensions": [Double(size.x), Double(size.y), Double(size.z)],
            "transform": numbers(surface.transform),
            "confidence": confidenceName(surface.confidence),
        ]
        if case .door(let isOpen) = surface.category {
            object["isOpen"] = isOpen
        }
        if surface.curve != nil {
            object["curved"] = true
        }
        if let parent = surface.parentIdentifier {
            object["parentId"] = parent.uuidString.lowercased()
        }
        if !surface.polygonCorners.isEmpty {
            object["polygonCorners"] = surface.polygonCorners.map { [Double($0.x), Double($0.y), Double($0.z)] }
        }
        return object
    }

    private static func confidenceName(_ confidence: CapturedRoom.Confidence) -> String {
        switch confidence {
        case .high: return "high"
        case .medium: return "medium"
        case .low: return "low"
        @unknown default: return "low"
        }
    }
}

/// RoomPlan's screen: Apple's RoomCaptureView, with its coaching and its model of the room as it grows, on the scan's own
/// session, a line saying what this is for, and two buttons. Done stops RoomPlan, which builds the room and
/// shows it for a moment before it is sent. Skip closes the screen without a room until then. RoomPlan's room as it grows is
/// held too: when RoomPlan stops with an error, or never finishes, what it had measured is sent and not lost. It ends once,
/// however it ends, and answers its caller then.
final class RoomCaptureController: UIViewController, RoomCaptureViewDelegate, RoomCaptureSessionDelegate {
    enum Outcome {
        case kept(CapturedRoom)
        case unfinished(CapturedRoom, String)
        case cancelled
        case sessionEnded(String)
        case failed(String)
    }

    /// How long RoomPlan may take to build the room after Done before the room as it grew is sent instead, in seconds, so the
    /// scan's save never waits for ever. Not measured: how long RoomPlan takes to build one room is an open question of
    /// docs/factory/23-roomplan-capture/0001-device-spike.md, and Checklist D row 23 records it.
    private static let buildTimeout: TimeInterval = 30
    /// How long the finished room shows before it is sent, in seconds. Save room sends it sooner.
    private static let showFor: TimeInterval = 2.5

    private let session: ARSession
    private let onEnd: (Outcome) -> Void
    private var captureView: RoomCaptureView?
    private let cancelButton = UIButton(type: .system)
    private let doneButton = UIButton(type: .system)
    private let hint = UILabel()
    private var isRunning = false
    private var isStopped = false
    private var built: CapturedRoom?
    /// The room as RoomPlan last had it, while it ran.
    private var growing: CapturedRoom?
    private var hasEnded = false

    init(session: ARSession, onEnd: @escaping (Outcome) -> Void) {
        self.session = session
        self.onEnd = onEnd
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let captureView = RoomCaptureView(frame: view.bounds, arSession: session)
        captureView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        captureView.delegate = self
        captureView.captureSession.delegate = self
        view.addSubview(captureView)
        self.captureView = captureView

        style(cancelButton, title: "Skip", action: #selector(cancelTapped))
        style(doneButton, title: "Done", action: #selector(doneTapped))
        let buttons = UIStackView(arrangedSubviews: [cancelButton, doneButton])
        buttons.axis = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? .vertical : .horizontal
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (controller: RoomCaptureController, _: UITraitCollection) in
            buttons.axis = controller.traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? .vertical : .horizontal
        }
        buttons.distribution = .fillEqually
        buttons.spacing = 16
        buttons.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(buttons)

        hint.text = "Last step: point at each wall as you walk around. Your scan still saves if you skip."
        hint.font = .preferredFont(forTextStyle: .subheadline)
        hint.adjustsFontForContentSizeCategory = true
        hint.textColor = .white
        hint.textAlignment = .center
        hint.numberOfLines = 0
        hint.shadowColor = UIColor.black.withAlphaComponent(0.8)
        hint.shadowOffset = CGSize(width: 0, height: 1)
        hint.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(hint)
        NSLayoutConstraint.activate([
            hint.leadingAnchor.constraint(equalTo: buttons.leadingAnchor),
            hint.trailingAnchor.constraint(equalTo: buttons.trailingAnchor),
            hint.bottomAnchor.constraint(equalTo: buttons.topAnchor, constant: -12),
            buttons.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
            buttons.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
            buttons.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16),
            cancelButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
            doneButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Shown after it had already ended (UIKit took the presentation late): nothing waits for it now.
        guard !hasEnded else {
            dismiss(animated: false)
            return
        }
        guard !isRunning, let captureView = captureView else { return }
        isRunning = true
        var configuration = RoomCaptureSession.Configuration()
        configuration.isCoachingEnabled = true
        captureView.captureSession.run(configuration: configuration)
    }

    @objc private func doneTapped() {
        if let room = built {
            end(.kept(room))
            return
        }
        guard isRunning, !isStopped else { return }
        stopRoomPlan()
        hint.isHidden = true
        doneButton.isEnabled = false
        doneButton.setTitle("Building…", for: .normal)
        DispatchQueue.main.asyncAfter(deadline: .now() + RoomCaptureController.buildTimeout) { [weak self] in
            guard let self = self, self.built == nil else { return }
            self.endUnfinished("RoomPlan did not finish the room in time.")
        }
    }

    @objc private func cancelTapped() {
        end(.cancelled)
    }

    /// Stops RoomPlan and leaves the ARKit session running (`stop(pauseARSession:)`, iOS 17): the page ends it, as it ends
    /// any scan. RoomPlan then builds the room and shows it (the delegate, below).
    private func stopRoomPlan() {
        guard isRunning, !isStopped else { return }
        isStopped = true
        captureView?.captureSession.stop(pauseARSession: false)
    }

    /// Ends the capture once: stops RoomPlan if it still runs, closes the screen, and answers with `outcome`.
    func end(_ outcome: Outcome) {
        guard !hasEnded else { return }
        hasEnded = true
        stopRoomPlan()
        if presentingViewController != nil {
            dismiss(animated: true)
        }
        onEnd(outcome)
    }

    /// RoomPlan will not finish this room. A wall is what makes the room as it grew worth keeping.
    private func endUnfinished(_ reason: String) {
        if let room = growing, !room.walls.isEmpty {
            end(.unfinished(room, reason))
        } else {
            end(.failed(reason))
        }
    }

    // MARK: - RoomCaptureSessionDelegate

    /// RoomPlan's room as it grows. RoomPlan does not say which queue it calls on.
    func captureSession(_ session: RoomCaptureSession, didUpdate room: CapturedRoom) {
        DispatchQueue.main.async { self.growing = room }
    }

    // MARK: - RoomCaptureViewDelegate

    /// RoomPlan has stopped, after Done or by itself. With an error (the room too large, tracking lost, the phone too hot)
    /// it builds nothing.
    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: (any Error)?) -> Bool {
        if let error = error {
            endUnfinished("RoomPlan stopped: \(error.localizedDescription)")
            return false
        }
        return !hasEnded
    }

    /// RoomPlan has built the room and shows it. It is sent in a moment, or at once with Save room: nobody loses it by not
    /// tapping a second button, or by tapping Skip to be done.
    func captureView(didPresent processedResult: CapturedRoom, error: (any Error)?) {
        if let error = error {
            endUnfinished("RoomPlan could not build the room: \(error.localizedDescription)")
            return
        }
        guard !hasEnded else { return }
        built = processedResult
        hint.isHidden = true
        cancelButton.isHidden = true
        doneButton.isEnabled = true
        doneButton.setTitle("Save room", for: .normal)
        DispatchQueue.main.asyncAfter(deadline: .now() + RoomCaptureController.showFor) { [weak self] in
            self?.end(.kept(processedResult))
        }
    }

    private func style(_ button: UIButton, title: String, action: Selector) {
        button.setTitle(title, for: .normal)
        button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        button.titleLabel?.adjustsFontForContentSizeCategory = true
        button.titleLabel?.numberOfLines = 0
        button.titleLabel?.textAlignment = .center
        button.setTitleColor(.white, for: .normal)
        button.setTitleColor(UIColor.white.withAlphaComponent(0.5), for: .disabled)
        button.backgroundColor = UIColor.black.withAlphaComponent(0.55)
        button.layer.cornerRadius = 14
        button.addTarget(self, action: action, for: .touchUpInside)
    }
}

/// Whether the room is in the scan's frame (the extension's notes): an anchor put into the session before RoomPlan runs,
/// which must still be there, where it was put, when the capture ends, and tracking read four times a second in between,
/// which must never go back to initializing, as it does when ARKit starts tracking again. An anchor alone would not do: a
/// session run again with `resetTracking` and without `removeExistingAnchors` keeps its anchors at the same numbers in the
/// new frame.
final class RoomFrameCheck {
    /// How far the anchor may have moved and still count as where it was, in metres: ARKit may refine an anchor as it maps.
    /// Not measured.
    private static let anchorTolerance: Float = 0.05

    private let session: ARSession
    private let anchor: ARAnchor?
    private var timer: Timer?
    private var restarted = false

    init(session: ARSession) {
        self.session = session
        if let camera = session.currentFrame?.camera {
            let anchor = ARAnchor(name: "companion-scan.room-frame-check", transform: camera.transform)
            session.add(anchor: anchor)
            self.anchor = anchor
        } else {
            self.anchor = nil
        }
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            self?.watch()
        }
    }

    private func watch() {
        guard let state = session.currentFrame?.camera.trackingState else { return }
        if case .limited(.initializing) = state {
            restarted = true
        }
    }

    /// `scan` or `unverified`, and the check is over: the watch stops and the anchor goes.
    func finish() -> String {
        timer?.invalidate()
        timer = nil
        guard let anchor = anchor else { return "unverified" }
        let now = session.currentFrame?.anchors.first { $0.identifier == anchor.identifier }
        session.remove(anchor: anchor)
        guard let found = now, !restarted else { return "unverified" }
        let moved = simd_distance(found.transform.columns.3, anchor.transform.columns.3)
        return moved <= RoomFrameCheck.anchorTolerance ? "scan" : "unverified"
    }
}
