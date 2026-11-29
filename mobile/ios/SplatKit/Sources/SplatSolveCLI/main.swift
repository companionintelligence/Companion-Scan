// Companion Scan. The Mac's splat solve as a command: a capture session folder in (kf-NNNNN.jpg and keyframes.jsonl, as
// the Scan server stores them), a PLY and an SPZ out, and progress as JSON lines on stdout. The pipeline is SplatSolve's,
// the one the iPhone runs (SplatSolver); this file reads arguments and signals, and reports.
//
//   scan-splat-solve --session <folder> --out <empty folder> [--quality standard|high] [--iterations N]
//                    [--max-frames N] [--max-dimension N] [--gaussians N] [--holdout N] [--no-image-tracks]
//                    [--exit-with-parent]
//   scan-splat-solve --check
//
// A server session has no ARKit feature points, so the command tracks points through the images for bundle adjustment
// (ImageFeatureTracks); --no-image-tracks leaves them out, to compare. --holdout N keeps every Nth view out of
// training and reports its PSNR and SSIM.
//
// stdout carries one JSON object a line, each with an "event"; the processing log and anything else goes to stderr.
// SIGINT or SIGTERM stops the solve at its next checkpoint, or after a grace period, removing all it wrote but
// solve.log. Exit status: 0 solved, 1 failed, 2 refused (bad arguments, or a capture that cannot be solved),
// 3 this Mac cannot solve, 130 stopped.
//
// Outputs in --out: splat.ply (3DGS axes) and splat.spz, both with the background shell; splat.view.spz without it;
// splat.png, a picture of the model; splat.json, the counts, size and bounds; solve.log.

#if os(macOS)

import Capture
import Darwin
import Foundation
import Metal
import MLX
import SplatSolve
import Trainer

/// The version of the lines on stdout.
let protocolVersion = 1
/// How long a stop waits for the solve to reach a checkpoint before ending the process.
let stopGrace: TimeInterval = 10

// MARK: - Reporting

/// Writes the events on the process's original stdout, which `main` moves aside so that nothing else can print into it.
final class Reporter: @unchecked Sendable {
    private let handle: FileHandle
    private let lock = NSLock()

    init(fileDescriptor: Int32) {
        handle = FileHandle(fileDescriptor: fileDescriptor, closeOnDealloc: false)
    }

    func emit(_ event: String, _ fields: [String: Any] = [:]) {
        var object = fields
        object["event"] = event
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
        else { return }
        data.append(0x0A)
        lock.lock()
        defer { lock.unlock() }
        try? handle.write(contentsOf: data)
    }
}

/// Times a solve starts over when macOS stops a GPU step because other apps are drawing.
let maxAttempts = 3
let attempt = ProcessInfo.processInfo.environment["SCAN_SPLAT_ATTEMPT"].flatMap(Int.init) ?? 1
// Smaller command buffers, so one is less often long enough for macOS to stop it (MLX reads these once, at start).
setenv("MLX_MAX_OPS_PER_BUFFER", "8", 0)
setenv("MLX_MAX_MB_PER_BUFFER", "16", 0)

let protocolDescriptor = dup(STDOUT_FILENO)
dup2(STDERR_FILENO, STDOUT_FILENO)
// A reader that went away must not end the process with SIGPIPE before it has cleaned up.
signal(SIGPIPE, SIG_IGN)
let reporter = Reporter(fileDescriptor: protocolDescriptor)

func fail(_ code: String, _ message: String, exitCode: Int32) -> Never {
    reporter.emit("error", ["code": code, "message": message])
    exit(exitCode)
}

/// MLX ends an error's text with the source file that raised it, a path on the machine that built the solver.
func readable(_ error: Any) -> String {
    "\(error)".replacingOccurrences(of: " at /.*:[0-9]+$", with: "", options: .regularExpression)
}

// MARK: - Arguments

struct Options {
    var session: URL?
    var out: URL?
    var iterations: Int?
    var maxFrames: Int?
    var maxDimension: Int?
    var gaussians: Int?
    var quality = SplatQuality.standard
    var holdout = 0
    var exitWithParent = false
    var check = false
    /// For comparing: solve without the image feature tracks (ImageFeatureTracks).
    var imageTracks = true
}

func parseOptions(_ arguments: [String]) -> Options {
    var options = Options()
    var rest = arguments[...]
    func value(_ name: String) -> String {
        guard let next = rest.popFirst() else { fail("usage", "\(name) needs a value", exitCode: 2) }
        return next
    }
    func count(_ name: String, _ range: ClosedRange<Int>) -> Int {
        guard let n = Int(value(name)), range.contains(n) else {
            fail("usage", "\(name) takes a number from \(range.lowerBound) to \(range.upperBound)", exitCode: 2)
        }
        return n
    }
    while let argument = rest.popFirst() {
        switch argument {
        case "--session": options.session = URL(fileURLWithPath: value(argument), isDirectory: true)
        case "--out": options.out = URL(fileURLWithPath: value(argument), isDirectory: true)
        case "--iterations": options.iterations = count(argument, 1...30_000)
        case "--max-frames": options.maxFrames = count(argument, CaptureSummary.minimumFrames...SessionFolder.maxRecords)
        case "--max-dimension": options.maxDimension = count(argument, 64...4096)
        case "--gaussians": options.gaussians = count(argument, 1000...2_000_000)
        case "--quality":
            guard let quality = SplatQuality(rawValue: value(argument)) else { fail("usage", "--quality takes standard or high", exitCode: 2) }
            options.quality = quality
        case "--holdout": options.holdout = count(argument, 2...1000)
        case "--exit-with-parent": options.exitWithParent = true
        case "--check": options.check = true
        case "--no-image-tracks": options.imageTracks = false
        default: fail("usage", "Unknown argument \(argument)", exitCode: 2)
        }
    }
    return options
}

// MARK: - Device

/// Why this Mac cannot solve, or nil.
func unsupportedReason() -> String? {
    guard SplatSolveSupport.isSupported else { return "Solving a splat needs a Mac with Apple silicon." }
    // The trainer's kernels and MLX's metallib come as resource bundles beside the program or in the app's Resources.
    let places = [Bundle.main.resourceURL, Bundle.main.bundleURL, Bundle.main.executableURL?.deletingLastPathComponent()]
        .compactMap { $0 }
    for name in ["SplatKit_Trainer.bundle", "mlx-swift_Cmlx.bundle"] {
        if !places.contains(where: { FileManager.default.fileExists(atPath: $0.appendingPathComponent(name).path) }) {
            return "The solver is not complete: \(name) is missing."
        }
    }
    do {
        try withError {
            let probe = MLXArray([Float(1), 2, 3]) * 2
            probe.eval()
        }
    } catch {
        return "The GPU could not run the solver: \(readable(error))"
    }
    return nil
}

// MARK: - Stopping

/// What a stop does: cancel the solve at its next checkpoint, and end the process if that takes too long.
final class Stopper: @unchecked Sendable {
    private let lock = NSLock()
    private var stopping = false
    private let ending = NSLock()
    private var solver: SplatSolver?
    var work: URL?
    var logCopy: (() -> Void)?

    var isStopping: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopping
    }

    func attach(_ solver: SplatSolver) {
        lock.lock()
        self.solver = solver
        let stopNow = stopping
        lock.unlock()
        if stopNow { solver.cancel() }
    }

    func stop() {
        lock.lock()
        guard !stopping else {
            lock.unlock()
            return
        }
        stopping = true
        let solver = self.solver
        lock.unlock()
        reporter.emit("stopping")
        solver?.cancel()
        DispatchQueue.global().asyncAfter(deadline: .now() + stopGrace) { [self] in
            finish()
        }
    }

    /// Reports the stop and ends the process.
    func finish() -> Never {
        end(130) { reporter.emit("cancelled") }
    }

    /// Ends a solve that cannot go on, from any thread, once: keeps its log, removes the working folder, reports, and ends
    /// the process without running the libraries' exit handlers, since the solve may still be running on its queue (a
    /// stop that outlived its grace, an MLX error inside the solve).
    /// Starts the solve over in a fresh process, after macOS stopped one of its GPU steps: MLX cannot carry on, but
    /// the same step usually passes when tried again. Returns only if the process could not be started again.
    func startOver(attempt: Int) {
        ending.lock()
        if let work { try? FileManager.default.removeItem(at: work) }
        reporter.emit("warning", ["message": "The Mac was busy drawing, so the GPU stopped the solve. Trying again (\(attempt) of \(maxAttempts))."])
        setenv("SCAN_SPLAT_ATTEMPT", String(attempt), 1)
        // The events go out on the process's own stdout, which main moved aside.
        dup2(protocolDescriptor, STDOUT_FILENO)
        execv(Bundle.main.executablePath ?? CommandLine.arguments[0], CommandLine.unsafeArgv)
        dup2(STDERR_FILENO, STDOUT_FILENO)
        ending.unlock()
    }

    func end(_ status: Int32, report: () -> Void) -> Never {
        // Never unlocked: a second caller waits here until the process is gone.
        ending.lock()
        logCopy?()
        if let work { try? FileManager.default.removeItem(at: work) }
        report()
        _exit(status)
    }
}

let stopper = Stopper()

/// An MLX error (a GPU command that failed, such as one macOS stops when other apps load the GPU, or an allocation)
/// ends the solve with its message: MLX would otherwise carry on, and crash reading an array it never computed.
let gpuFailed: @Sendable (String) -> Never = { message in
    if stopper.isStopping { stopper.finish() }
    FileHandle.standardError.write(Data((message + "\n").utf8))
    if message.contains("ImpactingInteractivity"), attempt < maxAttempts {
        stopper.startOver(attempt: attempt + 1)
    }
    stopper.end(1) {
        reporter.emit("error", ["code": "solve-failed", "message": "The GPU could not finish the solve: \(readable(message))"])
    }
}

let signalQueue = DispatchQueue(label: "splat-solve.signals")
let signalSources: [DispatchSourceSignal] = [SIGINT, SIGTERM].map { number in
    signal(number, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: number, queue: signalQueue)
    source.setEventHandler { stopper.stop() }
    source.resume()
    return source
}

// MARK: - Warnings and quality read from the log

/// Lines of the trainer's log that the person should hear about.
func warning(from line: String) -> String? {
    if line.hasPrefix("CostVolumeMVS produced 0 points") || line.hasPrefix("no sparse/LiDAR points") {
        return "Multi-view stereo found no surfaces, so the splat will likely be poor. Capture with more overlap and texture."
    }
    if line.hasPrefix("warning: 0 ORB match") {
        return "No features matched between frames, so the camera positions recorded at capture are used as they are."
    }
    if line.hasPrefix("warning: BA exploded scene scale") {
        return "The camera positions could not be refined, so the ones recorded at capture are used."
    }
    return nil
}

/// The held-out PSNR and SSIM that `--holdout` asks the trainer to log.
final class Quality: @unchecked Sendable {
    private var section = ""
    private(set) var values: [String: Any] = [:]

    func note(_ line: String) {
        if line.hasPrefix("[eval-holdout] held-out views:") { section = "heldOut" }
        if line.hasPrefix("[eval-holdout] training views:") { section = "training" }
        guard !section.isEmpty, line.hasPrefix("eval mean PSNR=") else { return }
        func number(_ key: String) -> Double? {
            guard let range = line.range(of: key) else { return nil }
            return Double(line[range.upperBound...].prefix { $0.isNumber || $0 == "." })
        }
        if let psnr = number("PSNR="), let ssim = number("SSIM=") {
            values[section] = ["psnr": psnr, "ssim": ssim]
        }
        section = ""
    }
}

// MARK: - Solving

func isEmptyOrMissing(_ folder: URL) -> Bool {
    guard FileManager.default.fileExists(atPath: folder.path) else { return true }
    let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [""]
    return names.allSatisfy { $0 == ".DS_Store" }
}

let options = parseOptions(Array(CommandLine.arguments.dropFirst()))

if options.check {
    let reason = unsupportedReason()
    reporter.emit("check", [
        "protocol": protocolVersion,
        "supported": reason == nil,
        "reason": reason ?? NSNull(),
        "device": MTLCreateSystemDefaultDevice()?.name ?? NSNull(),
    ])
    exit(reason == nil ? 0 : 3)
}

guard let session = options.session, let out = options.out else {
    fail("usage", "Both --session and --out are needed (or --check).", exitCode: 2)
}
guard isEmptyOrMissing(out) else { fail("usage", "--out must be an empty or new folder.", exitCode: 2) }
if let reason = unsupportedReason() { fail("unsupported-device", reason, exitCode: 3) }

// Held here so it lives as long as the process.
var parentWatch: DispatchSourceTimer?
if options.exitWithParent {
    let parent = getppid()
    let watch = DispatchSource.makeTimerSource(queue: signalQueue)
    watch.schedule(deadline: .now() + 1, repeating: 1)
    watch.setEventHandler { if getppid() != parent { stopper.stop() } }
    watch.resume()
    parentWatch = watch
}

var settings = SolveSettings.forDevice(quality: options.quality)
if let maxFrames = options.maxFrames { settings.maxFrames = maxFrames }
if let maxDimension = options.maxDimension { settings.targetMaxDim = maxDimension }
if let gaussians = options.gaussians { settings.gaussianCap = gaussians }

let work = out.appendingPathComponent(".work", isDirectory: true)
do {
    try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
} catch {
    fail("solve-failed", "The output folder could not be made: \(error.localizedDescription)", exitCode: 1)
}
stopper.work = work

reporter.emit("started", ["protocol": protocolVersion])
reporter.emit("progress", ["stage": "reading", "label": SolveStage.reading.label, "fraction": 0.0])

let solver = SplatSolver(
    store: SplatStore(root: work.appendingPathComponent("splats", isDirectory: true)),
    pending: PendingCapture(root: work.appendingPathComponent("pending", isDirectory: true)),
    settings: settings)
solver.iterationsOverride = options.iterations
solver.evalHoldoutEvery = options.holdout
solver.onMLXError = gpuFailed
stopper.attach(solver)
// A failed or stopped solve leaves its log behind; the working folder goes.
let logDestination = out.appendingPathComponent("solve.log")
stopper.logCopy = {
    let log = work.appendingPathComponent("pending/solve.log")
    if !FileManager.default.fileExists(atPath: logDestination.path) {
        try? FileManager.default.copyItem(at: log, to: logDestination)
    }
}

func abandon(_ code: String, _ message: String, exitCode: Int32) -> Never {
    stopper.logCopy?()
    try? FileManager.default.removeItem(at: work)
    fail(code, message, exitCode: exitCode)
}

// Reading and checking the capture, on the queue the solve runs on.
let loaded: (scene: CapturedScene, report: SessionFolder.Report)
let summary: CaptureSummary
var tracks = ImageFeatureTracks.Summary()
do {
    (loaded, summary) = try SplatSolver.queue.sync {
        try withErrorHandler({ gpuFailed($0) }) {
            var loaded = try SessionFolder.load(session, maxFrames: settings.maxFrames, maxDimension: settings.targetMaxDim)
            let summary = CaptureSummary.of(loaded.scene)
            // A server session has no ARKit feature points, so bundle adjustment gets tracks from the images instead.
            if options.imageTracks && summary.refusal == nil {
                let tracked = ImageFeatureTracks.adding(to: loaded.scene)
                (loaded.scene, tracks) = (tracked.scene, tracked.summary)
            }
            return (loaded, summary)
        }
    }
} catch let failure as SessionFolder.Failure {
    abandon(failure.code, failure.description, exitCode: 2)
} catch {
    abandon("solve-failed", "The capture could not be read: \(error.localizedDescription)", exitCode: 1)
}
if stopper.isStopping { stopper.finish() }

var warnings = loaded.report.warnings
if let short = summary.warning { warnings.append(short) }
// Nine in ten frames locked: the capture held its exposure.
solver.exposureLocked = loaded.report.used > 0 && loaded.report.lockedExposure * 10 >= loaded.report.used * 9
reporter.emit("session", [
    "records": loaded.report.records,
    "used": loaded.report.used,
    "width": loaded.report.width,
    "height": loaded.report.height,
    "reportedLens": loaded.report.reportedLens,
    "fovLens": loaded.report.fovLens,
    "otherEpoch": loaded.report.otherEpoch,
    "sharp": summary.kept,
    "views": summary.views,
    "tracks": tracks.tracks,
])
for message in warnings { reporter.emit("warning", ["message": message]) }
if let refusal = summary.refusal { abandon("capture-refused", refusal, exitCode: 2) }

// Progress, from the solve's own events, about twice a second and at every change of stage.
final class Latest: @unchecked Sendable {
    private let lock = NSLock()
    private var progress: SolveProgress?
    private var stage: SolveStage?

    /// Records `next`, and says whether it begins a stage.
    func update(_ next: SolveProgress) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        progress = next
        defer { stage = next.stage }
        return stage != next.stage
    }

    func report() {
        lock.lock()
        let progress = self.progress
        lock.unlock()
        guard let progress else { return }
        var fields: [String: Any] = [
            "stage": String(describing: progress.stage),
            "label": progress.stage.label,
            "fraction": (progress.fraction() * 10_000).rounded() / 10_000,
            "iteration": progress.iteration,
            "iterations": progress.iterations,
        ]
        if let loss = progress.loss, loss.isFinite { fields["loss"] = Double(loss) }
        reporter.emit("progress", fields)
    }
}

let latest = Latest()
let quality = Quality()
var reported = Set<String>()
let ticker = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "splat-solve.progress"))
ticker.schedule(deadline: .now() + 0.5, repeating: 0.5)
ticker.setEventHandler { latest.report() }
ticker.resume()

let events = SplatSolver.Events(
    progress: { next in
        if latest.update(next) { latest.report() }
    },
    log: { line in
        FileHandle.standardError.write(Data((line + "\n").utf8))
        quality.note(line)
        if let message = warning(from: line), reported.insert(message).inserted {
            reporter.emit("warning", ["message": message])
        }
    })

solver.solve(scene: loaded.scene, resumed: false, events: events) { result in
    ticker.cancel()
    switch result {
    case .success(let record):
        do {
            let fm = FileManager.default
            let store = solver.store
            try store.writeForegroundSPZ(id: record.id, to: out.appendingPathComponent("splat.view.spz"))
            try fm.moveItem(at: store.url(record.id, "ply"), to: out.appendingPathComponent("splat.ply"))
            try fm.moveItem(at: store.url(record.id, "spz"), to: out.appendingPathComponent("splat.spz"))
            try? fm.moveItem(at: store.url(record.id, "png"), to: out.appendingPathComponent("splat.png"))
            try? fm.moveItem(at: store.url(record.id, "log"), to: logDestination)
            var fields: [String: Any] = [
                "name": record.id,
                "ply": "splat.ply",
                "spz": "splat.spz",
                "view": "splat.view.spz",
                "gaussians": record.gaussianCount,
                "background": record.backgroundSplatCount,
                "frames": record.frameCount,
                "iterations": record.iterations,
                "seconds": (record.durationSeconds * 10).rounded() / 10,
                "center": record.center.map(Double.init),
                "radius": Double(record.radius),
            ]
            if let viewFrom = record.viewFrom { fields["viewFrom"] = viewFrom.map(Double.init) }
            if !quality.values.isEmpty { fields["holdout"] = quality.values }
            let summaryData = try JSONSerialization.data(withJSONObject: fields, options: [.prettyPrinted, .sortedKeys])
            try summaryData.write(to: out.appendingPathComponent("splat.json"))
            try? fm.removeItem(at: work)
            reporter.emit("done", fields)
            exit(0)
        } catch {
            abandon("solve-failed", "The splat could not be saved: \(error.localizedDescription)", exitCode: 1)
        }
    case .failure(let error):
        if error is SolveGate.Cancelled || stopper.isStopping { stopper.finish() }
        abandon("solve-failed", readable(error), exitCode: 1)
    }
}

dispatchMain()

#else

import Foundation

print("scan-splat-solve is a macOS program.")
exit(3)

#endif
