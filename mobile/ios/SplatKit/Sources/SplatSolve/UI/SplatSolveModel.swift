// Companion Scan. The state of the splat flow: guided capture, the check of the capture, the solve and the list of
// splats on the phone. The capture and training behaviour is upstream Splatelier's (App/Splatelier's
// CaptureViewModel and TrainingViewModel, Apache-2.0).

#if os(iOS)

import AVFoundation
import Capture
import SwiftUI
import Trainer
import UIKit
import os

@MainActor
final class SplatSolveModel: ObservableObject {
    enum Screen: Equatable {
        case start
        case requestingCamera
        case capturing
        case finishing
        case review
        case solving
        case failed(String)
    }

    /// Below this much memory left to the app, a capture stops and keeps what it has.
    private static let lowMemoryBytes = 450 << 20

    @Published private(set) var screen: Screen = .start
    @Published private(set) var diagnostics = CaptureDiagnostics()
    private(set) var captureCoach = SplatCaptureCoach()
    @Published private(set) var captureSeconds = 0
    @Published private(set) var summary: CaptureSummary?
    @Published private(set) var progress: SolveProgress?
    @Published private(set) var fraction = 0.0
    @Published private(set) var elapsed: TimeInterval = 0
    @Published private(set) var preview: UIImage?
    @Published private(set) var throttle: ThermalThrottleState = .normal
    @Published private(set) var thermalState = ProcessInfo.processInfo.thermalState
    @Published private(set) var lowPowerMode = ProcessInfo.processInfo.isLowPowerModeEnabled
    @Published private(set) var splats: [SplatRecord] = []
    @Published private(set) var pendingCapture: PendingCapture.Item?
    /// Why the last solve ended without a splat, when it wrote that down (the GPU failed, or the solve threw).
    @Published private(set) var lastFailure: PendingCapture.Failure?
    @Published private(set) var stopping = false
    /// A message on the start screen: the camera refused, a capture that stopped early or failed.
    @Published var notice: String?
    @Published private(set) var cameraRefused = false

    let configuration: SplatSolveConfiguration
    private(set) var captureSession: ARKitCaptureSession?
    /// Why ARKit ended the capture, once it has: an interruption, or a failed session.
    private var captureEnded: String?
    private var capturedScene: CapturedScene?
    private var solver: SplatSolver?
    private var timer: Timer?
    private var startedAt = Date()
    private var observers: [NSObjectProtocol] = []
    private let idleTimerWasDisabled = UIApplication.shared.isIdleTimerDisabled
    private var onFinish: ((SplatSolveOutcome) -> Void)?
    /// The flow is over. Late results of a solve it cancelled are then ignored, so the recovery copy stays.
    private var tornDown = false

    /// High where this iPhone has the memory for it; chosen on the start screen, before the capture.
    let supportsHighQuality = SolveSettings.high() != nil
    @Published var quality: SplatQuality = SolveSettings.high() == nil ? .standard : .high
    var settings: SolveSettings {
        quality == .high ? SolveSettings.high() ?? configuration.settings : configuration.settings
    }
    var store: SplatStore { configuration.store }
    var frameCount: Int { capturedScene?.frames.count ?? 0 }

    init(configuration: SplatSolveConfiguration, onFinish: @escaping (SplatSolveOutcome) -> Void) {
        self.configuration = configuration
        self.onFinish = onFinish
        // GPU work is allowed only while the app is active (SolveGate).
        SolveGate.setPaused(UIApplication.shared.applicationState != .active)
        observe()
        refresh()
        // Temporary files a killed run left behind, after any solve still winding down.
        SplatSolver.queue.async { CaptureScratch.removeLeftovers() }
        // Compile the capture preview's shaders ahead, so the first capture does not wait for them.
        DispatchQueue.global(qos: .userInitiated).async { CaptureSurfelRenderer.prewarm() }
    }

    func refresh() {
        splats = configuration.store.list()
        pendingCapture = configuration.pending.item()
        lastFailure = configuration.pending.lastFailure()
    }

    // MARK: - Capture

    func startCapture() {
        guard SplatSolveSupport.isSupported, screen == .start else { return }
        notice = nil
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            beginCapture()
        case .notDetermined:
            screen = .requestingCamera
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    guard let self, !self.tornDown, self.screen == .requestingCamera else { return }
                    self.screen = .start
                    if granted { self.beginCapture() } else { self.refuseCamera() }
                }
            }
        default:
            refuseCamera()
        }
    }

    private func refuseCamera() {
        cameraRefused = true
        notice = "Scan is not allowed to use the camera. Allow it in Settings."
    }

    private func beginCapture() {
        cameraRefused = false
        var config = CaptureConfiguration(maxFrames: settings.maxFrames, targetMaxDim: settings.targetMaxDim)
        // As upstream's app: LiDAR depth stays off (experimental), live MVS draws the coverage, and blurred or badly
        // exposed frames are dropped during capture. Exposure and white balance lock after a second.
        config.enableLiDARDepth = false
        config.liveReconstructionMode = .mvs
        config.enableRealtimeQualityGate = true
        config.realtimeQualityGate.enabled = true
        let session = ARKitCaptureSession(configuration: config)
        do {
            try session.start()
        } catch {
            notice = "The capture could not start: \(error)"
            return
        }
        captureSession = session
        captureEnded = nil
        captureCoach = SplatCaptureCoach()
        diagnostics = CaptureDiagnostics()
        startedAt = Date()
        captureSeconds = 0
        screen = .capturing
        keepAwake(true)
        startTimer(every: 0.1) { [weak self] in self?.pollCapture() }
    }

    private func pollCapture() {
        guard let session = captureSession, screen == .capturing else { return }
        let snapshot = session.diagnostics
        captureCoach.update(kept: snapshot.keptFrameCount, rejected: snapshot.qualityRejectedFrameCount,
                            blurred: snapshot.qualityRejectedBlurCount, badlyExposed: snapshot.qualityRejectedExposureCount)
        diagnostics = snapshot
        let seconds = Int(Date().timeIntervalSince(startedAt))
        if seconds != captureSeconds { captureSeconds = seconds }
        if snapshot.interrupted && captureEnded == nil {
            captureEnded = "The capture stopped early: Scan was interrupted, for example by a call or another app."
        }
        // The check of a capture works on the GPU, so it waits until the app is in front again.
        if let reason = captureEnded, UIApplication.shared.applicationState == .active { return endCapture(because: reason) }
        let available = os_proc_available_memory()
        if available > 0 && available < Self.lowMemoryBytes {
            stopCapture(because: "The capture stopped early: the phone is low on memory.")
        }
    }

    func stopCapture(because reason: String? = nil) {
        guard screen == .capturing, let session = captureSession else { return }
        screen = .finishing
        stopTimer()
        if let reason { notice = reason }
        Task { [weak self] in
            do {
                let scene = try await session.stopCapture()
                guard let self, !self.tornDown, self.screen == .finishing else { return }
                self.captureSession = nil
                self.capturedScene = scene
                self.summary = nil
                self.screen = .review
                self.keepAwake(false)
                self.checkCapture(scene)
            } catch {
                guard let self, !self.tornDown, self.screen == .finishing else { return }
                self.discardCapture()
                self.notice = "The capture could not be kept: \(error)"
            }
        }
    }

    private func checkCapture(_ scene: CapturedScene) {
        // The scene is not Sendable; only the solve queue reads its images from here on.
        nonisolated(unsafe) let captured = scene
        SplatSolver.queue.async { [weak self] in
            let summary = CaptureSummary.of(captured)
            DispatchQueue.main.async {
                guard let self, self.screen == .review else { return }
                self.summary = summary
            }
        }
    }

    /// The capture session failed while capturing (the camera was taken away, say).
    func captureFailed(_ message: String) {
        guard screen == .capturing else { return }
        captureEnded = "The capture stopped: \(message)"
    }

    /// Closes a capture that ARKit ended. Its frames go on to the review. With none there is nothing to review.
    private func endCapture(because reason: String) {
        if diagnostics.keptFrameCount > 0 { return stopCapture(because: reason) }
        discardCapture()
        notice = reason
    }

    func discardCapture() {
        stopTimer()
        captureSession?.cancel()
        captureSession = nil
        capturedScene = nil
        summary = nil
        screen = .start
        keepAwake(false)
        refresh()
    }

    // MARK: - Solve

    func makeSplat() {
        guard screen == .review, let scene = capturedScene, summary?.refusal == nil, summary != nil else { return }
        capturedScene = nil
        notice = nil
        solve(scene, resumed: false)
    }

    func resumePending() {
        guard let item = configuration.pending.item() else { return refresh() }
        prepareSolving()
        SplatSolver.queue.async { [weak self] in
            let loaded = Result { try CaptureDatasetStore.load(from: item.url) }
            DispatchQueue.main.async {
                guard let self, !self.tornDown, self.screen == .solving, self.solver == nil else { return }
                if self.stopping {
                    self.configuration.pending.remove()
                    return self.backToStart()
                }
                switch loaded {
                case .success(let scene):
                    self.solve(scene, resumed: true)
                case .failure(let error):
                    self.stopTimer()
                    self.keepAwake(false)
                    self.screen = .failed("The saved capture could not be read: \(error)")
                }
            }
        }
    }

    private func prepareSolving() {
        screen = .solving
        stopping = false
        preview = nil
        throttle = .normal
        progress = nil
        fraction = 0
        elapsed = 0
        startedAt = Date()
        keepAwake(true)
        startTimer(every: 0.5) { [weak self] in self?.pollSolve() }
    }

    private func solve(_ scene: CapturedScene, resumed: Bool) {
        if screen != .solving { prepareSolving() }
        let solver = SplatSolver(store: configuration.store, pending: configuration.pending, settings: settings)
        // The guided capture locks exposure and white balance a second after it starts.
        solver.exposureLocked = true
        // A failed GPU command: write down why beside the recovery copy, then end the app, as MLX would on the next
        // array it reads. The start screen shows the note on the next launch.
        solver.onMLXError = SplatSolver.terminatingOnMLXError(pending: configuration.pending)
        self.solver = solver
        let events = SplatSolver.Events(
            progress: { [weak self] value in DispatchQueue.main.async { self?.progress = value } },
            preview: { [weak self] frame in
                let image = SplatSolveModel.image(frame)
                DispatchQueue.main.async { self?.preview = image }
            },
            thermal: { [weak self] state in DispatchQueue.main.async { self?.throttle = state } }
        )
        solver.solve(scene: scene, resumed: resumed, events: events) { [weak self] result in
            DispatchQueue.main.async { self?.solveEnded(result) }
        }
    }

    private func pollSolve() {
        elapsed = Date().timeIntervalSince(startedAt)
        if let progress { fraction = max(fraction, progress.fraction()) }
    }

    private func solveEnded(_ result: Result<SplatRecord, Error>) {
        guard !tornDown else { return }
        solver = nil
        stopTimer()
        keepAwake(false)
        switch result {
        case .success(let record):
            refresh()
            finish(.view(splatID: record.id))
        case .failure(let error) where error is SolveGate.Cancelled:
            // Cancelled by the person: the capture is discarded. A close keeps it (tearDown).
            configuration.pending.remove()
            backToStart()
        case .failure(let error):
            refresh()
            screen = .failed("\(error)")
        }
    }

    func cancelSolve() {
        guard screen == .solving, !stopping else { return }
        stopping = true
        solver?.cancel()
    }

    private func backToStart() {
        stopTimer()
        keepAwake(false)
        stopping = false
        screen = .start
        refresh()
    }

    func discardPending() {
        configuration.pending.remove()
        if case .failed = screen { screen = .start }
        refresh()
    }

    /// Forgets the note of why the last solve ended and keeps the capture.
    func dismissLastFailure() {
        configuration.pending.clearFailure()
        refresh()
    }

    // MARK: - Splats

    func view(_ record: SplatRecord) {
        finish(.view(splatID: record.id))
    }

    func delete(_ record: SplatRecord) {
        try? configuration.store.delete(id: record.id)
        refresh()
    }

    // MARK: - Leaving

    func close() {
        finish(.closed)
    }

    private func finish(_ outcome: SplatSolveOutcome) {
        let finish = onFinish
        tearDown()
        finish?(outcome)
    }

    /// Stops whatever runs. A solve cancelled here keeps its recovery copy, so it can be trained later.
    func tearDown() {
        guard !tornDown else { return }
        tornDown = true
        onFinish = nil
        stopTimer()
        captureSession?.cancel()
        captureSession = nil
        capturedScene = nil
        solver?.cancel()
        solver = nil
        SolveGate.setPaused(false)
        UIApplication.shared.isIdleTimerDisabled = idleTimerWasDisabled
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
    }

    // MARK: - Plumbing

    private func keepAwake(_ awake: Bool) {
        UIApplication.shared.isIdleTimerDisabled = awake || idleTimerWasDisabled
    }

    private func startTimer(every interval: TimeInterval, _ tick: @escaping @MainActor () -> Void) {
        stopTimer()
        let timer = Timer(timeInterval: interval, repeats: true) { _ in
            MainActor.assumeIsolated { tick() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func stopTimer() {
        timer?.invalidate()
        timer = nil
    }

    private func observe() {
        let center = NotificationCenter.default
        func on(_ name: Notification.Name, _ handler: @escaping @MainActor (SplatSolveModel) -> Void) {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    if let self { handler(self) }
                }
            })
        }
        on(UIApplication.willResignActiveNotification) { _ in SolveGate.setPaused(true) }
        on(UIApplication.didBecomeActiveNotification) { _ in SolveGate.setPaused(false) }
        on(ProcessInfo.thermalStateDidChangeNotification) { $0.thermalState = ProcessInfo.processInfo.thermalState }
        on(.NSProcessInfoPowerStateDidChange) { $0.lowPowerMode = ProcessInfo.processInfo.isLowPowerModeEnabled }
        on(UIApplication.didReceiveMemoryWarningNotification) {
            $0.stopCapture(because: "The capture stopped early: the phone is low on memory.")
        }
    }

    /// A picture of the model, turned upright (the training views are in the sensor's orientation).
    nonisolated static func image(_ frame: TrainingPreviewFrame) -> UIImage? {
        guard let provider = CGDataProvider(data: Data(frame.rgba) as CFData),
              let image = CGImage(
                width: frame.width, height: frame.height, bitsPerComponent: 8, bitsPerPixel: 32,
                bytesPerRow: frame.width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        else { return nil }
        let turns = SplatGeometry.uprightQuarterTurns(viewmat: frame.viewmat)
        return UIImage(cgImage: image, scale: 1, orientation: .turnedClockwise(turns))
    }
}

extension UIImage.Orientation {
    /// Shows the image turned clockwise by `quarterTurns` quarter turns.
    static func turnedClockwise(_ quarterTurns: Int) -> UIImage.Orientation {
        switch ((quarterTurns % 4) + 4) % 4 {
        case 1: return .right
        case 2: return .down
        case 3: return .left
        default: return .up
        }
    }
}

#endif
