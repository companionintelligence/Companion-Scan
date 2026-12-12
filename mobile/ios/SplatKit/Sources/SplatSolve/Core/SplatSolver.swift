// Companion Scan. One solve: a capture to a finished splat in the store, on the device's GPU. The steps are
// upstream Splatelier's (App/Splatelier/TrainingViewModel.swift): keep a recovery copy, prepare the geometry
// (frame quality, bundle adjustment, multi-view stereo), train with the app preset, write the PLY; then SPZ and the
// record. It runs on its own serial queue and does not depend on UIKit, so a Mac app can use it too.

import Capture
import Foundation
import MLX
import Trainer

public final class SplatSolver: @unchecked Sendable {
    /// Every solve and capture check runs here, one at a time: MLX work stays on one queue.
    public static let queue = DispatchQueue(label: "com.companionintelligence.splatsolve", qos: .userInitiated)

    /// Progress and pictures of a running solve. Called on `queue`.
    public struct Events {
        public var progress: (SolveProgress) -> Void = { _ in }
        public var preview: (TrainingPreviewFrame) -> Void = { _ in }
        public var thermal: (ThermalThrottleState) -> Void = { _ in }
        /// Each line of the processing log, as it is written.
        public var log: (String) -> Void = { _ in }
        public init(
            progress: @escaping (SolveProgress) -> Void = { _ in },
            preview: @escaping (TrainingPreviewFrame) -> Void = { _ in },
            thermal: @escaping (ThermalThrottleState) -> Void = { _ in },
            log: @escaping (String) -> Void = { _ in }
        ) {
            self.progress = progress
            self.preview = preview
            self.thermal = thermal
            self.log = log
        }
    }

    public enum Failure: Error, Equatable, CustomStringConvertible {
        case noStorage(needed: Int64)
        /// Training ended, but the splat has hardly any Gaussians of its own: `foreground` outside the background shell.
        case emptySplat(foreground: Int, minimum: Int)

        public var description: String {
            switch self {
            case .noStorage(let needed):
                return "Not enough free storage: about \(ByteCountFormatter.string(fromByteCount: needed, countStyle: .file)) is needed."
            case .emptySplat(let foreground, let minimum):
                return "The splat came out empty: training made \(foreground) Gaussians of the scene, and at least \(minimum) are needed. "
                    + "The capture probably saw too little. Go round something with texture, in even light, with the camera moving."
            }
        }
    }

    public let store: SplatStore
    public let pending: PendingCapture
    public let settings: SolveSettings
    /// For tests: train this many iterations instead of the recommendation for the frame count.
    public var iterationsOverride: Int?
    /// The capture held exposure and white balance still. High quality then fits no per-frame gain: over a long run
    /// the gains drift and shift the splat's colours (held-out PSNR 17.8 dB against 19.4 without, 74 frames).
    public var exposureLocked = false
    /// For measuring quality: leave every Nth view out of training and log its PSNR and SSIM afterwards. 0, the
    /// default, trains on every view.
    public var evalHoldoutEvery = 0
    /// For a program that can end itself: called on `queue` with the first MLX error, before MLX carries on to arrays
    /// it never computed, which crashes when one is read. It must not return. Without it, the error is thrown when the
    /// solve's work returns, if it gets that far. An app sets `terminatingOnMLXError`.
    public var onMLXError: (@Sendable (String) -> Never)?

    private let lock = NSLock()
    private var running = false
    private var cancelRequested = false

    public init(store: SplatStore = SplatStore(), pending: PendingCapture = PendingCapture(), settings: SolveSettings = .forDevice()) {
        self.store = store
        self.pending = pending
        self.settings = settings
    }

    /// An `onMLXError` for an app. It writes down what failed beside the recovery copy (`PendingCapture.markFailed`), so the
    /// next launch can say why the solve ended, and then ends the process without running its exit handlers, which a
    /// failed GPU command can leave hanging or crashing in MLX's and Metal's teardown. `terminate` is for tests.
    public static func terminatingOnMLXError(
        pending: PendingCapture,
        terminate: @escaping @Sendable (Int32) -> Never = { _exit($0) }
    ) -> @Sendable (String) -> Never {
        { message in
            pending.markFailed(SplatSolver.readableMessage(message))
            terminate(1)
        }
    }

    /// An error's text for the person. MLX ends its messages with the source file that raised them, a path on the
    /// machine that built the library.
    public static func readableMessage(_ error: Any) -> String {
        "\(error)".replacingOccurrences(of: " at /.*:[0-9]+$", with: "", options: .regularExpression)
    }

    /// Stops the solve at its next checkpoint. The completion gets `SolveGate.Cancelled`. The recovery copy stays;
    /// the caller removes it when the person meant to discard the capture.
    public func cancel() {
        lock.lock()
        defer { lock.unlock() }
        cancelRequested = true
        if running { SolveGate.cancel() }
    }

    /// Solves `scene`. A `resumed` scene was loaded from the recovery copy, which is then not saved again.
    public func solve(
        scene: CapturedScene, resumed: Bool, events: Events,
        completion: @escaping (Result<SplatRecord, Error>) -> Void
    ) {
        Self.queue.async { [self] in
            lock.lock()
            running = true
            SolveGate.clearCancel()
            if cancelRequested { SolveGate.cancel() }
            lock.unlock()
            let result = Result { try run(scene: scene, resumed: resumed, events: events) }
            // Why it ended, beside the recovery copy it left, for the next launch to say. A cancel is not a failure.
            if case .failure(let error) = result, !(error is SolveGate.Cancelled) {
                pending.markFailed(Self.readableMessage(error))
            }
            lock.lock()
            running = false
            SolveGate.clearCancel()
            lock.unlock()
            MLX.Memory.clearCache()
            completion(result)
        }
    }

    private func run(scene: CapturedScene, resumed: Bool, events: Events) throws -> SplatRecord {
        let started = Date()
        let frameCount = scene.frames.count
        let iterations = iterationsOverride ?? settings.iterations(frameCount: frameCount)
        let cacheLimit = MLX.Memory.cacheLimit
        if let limit = settings.cacheLimitBytes { MLX.Memory.cacheLimit = limit }
        defer { MLX.Memory.cacheLimit = cacheLimit }

        // The recovery copy, which also lets training release the frames from memory. A resumed one keeps it, and the
        // note of why the last try stopped goes: this try writes its own if it stops too.
        if resumed { pending.clearFailure() }
        var dataset: CaptureDatasetFiles? = resumed ? scene.savedDataset : nil
        if !resumed {
            let url = try pending.prepare()
            // The outputs need room too, whether or not the copy fits.
            let outputs: Int64 = 300 << 20
            let free = Self.freeBytes(at: pending.root)
            if let free, free < outputs { throw Failure.noStorage(needed: outputs) }
            if free.map({ $0 > settings.datasetBytes(frameCount: frameCount) + outputs }) ?? true {
                dataset = try? CaptureDatasetStore.save(scene, to: url)
            }
        }

        let log = SolveLog(url: pending.root.appendingPathComponent("solve.log"))
        defer { log.close() }
        log.write("=== solve of \(frameCount) frames, \(settings.quality.rawValue) quality, \(iterations) iterations, "
            + "\(settings.gaussianCap) Gaussians at most, "
            + "recovery copy: \(dataset != nil ? "saved" : "none") ===")

        var progress = SolveProgress(iterations: iterations)
        events.progress(progress)
        let note: (String) -> Void = { line in
            log.write(line)
            events.log(line)
            let before = progress
            progress.note(line)
            if progress != before { events.progress(progress) }
        }

        let id = try store.makeFolder(date: started)
        var finished = false
        defer { if !finished { try? store.delete(id: id) } }

        // An MLX error (a failed GPU command, out of memory) becomes a thrown error rather than ending the app, unless
        // MLX goes on to read an array it never computed first, which crashes (see onMLXError).
        try withError {
            try reportingMLXErrors {
                try SolveGate.checkpoint()
                let geometry = try CaptureTraining.prepareGeometry(scene: scene, log: note)
                try SolveGate.checkpoint()
                let cap = settings.gaussianCap
                _ = try CaptureTraining.train(
                    geometry: geometry,
                    iterations: iterations,
                    strategy: CaptureTraining.AppPreset.strategy(iterations: iterations, cap: cap),
                    evalHoldoutEvery: evalHoldoutEvery,
                    trainingViewCap: settings.trainingViewCap(frameCount: frameCount),
                    maxInitGaussians: settings.initialGaussians,
                    fineResample: settings.fineResample,
                    finalResample: settings.finalResample,
                    outputPLY: store.url(id, "ply"),
                    thumbnailPNG: store.url(id, "png"),
                    photometricGains: settings.quality == .high && exposureLocked ? nil : CaptureTraining.AppPreset.photometricGains,
                    onThermalThrottle: events.thermal,
                    onPreview: events.preview,
                    log: note
                )
            }
        }
        MLX.Memory.clearCache()

        progress.startExport()
        events.progress(progress)
        let record: SplatRecord
        do {
            record = try SplatPackager.package(
                id: id, store: store, createdAt: started, frameCount: frameCount, iterations: iterations,
                duration: Date().timeIntervalSince(started))
        } catch {
            log.write("=== not finished: \(Self.readableMessage(error)) ===")
            throw error
        }
        finished = true
        log.write(String(format: "=== done in %.0f s: %d gaussians ===", record.durationSeconds, record.gaussianCount))
        log.close()
        try? FileManager.default.moveItem(at: log.url, to: store.url(id, "log"))
        dataset?.retire()
        pending.remove()
        return record
    }

    private func reportingMLXErrors<R>(_ body: () throws -> R) throws -> R {
        guard let onMLXError else { return try body() }
        return try withErrorHandler({ onMLXError($0) }, body)
    }

    static func freeBytes(at url: URL) -> Int64? {
        let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        guard let bytes = values?.volumeAvailableCapacityForImportantUsage, bytes > 0 else { return nil }
        return bytes
    }
}

/// The processing log, flushed line by line so the lines before an iOS kill survive it.
final class SolveLog: @unchecked Sendable {
    let url: URL
    private var handle: FileHandle?

    init(url: URL) {
        self.url = url
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        _ = FileManager.default.createFile(atPath: url.path, contents: nil)
        handle = try? FileHandle(forWritingTo: url)
    }

    func write(_ line: String) {
        guard let handle, let data = (line + "\n").data(using: .utf8) else { return }
        try? handle.write(contentsOf: data)
        try? handle.synchronize()
    }

    func close() {
        try? handle?.close()
        handle = nil
    }
}
