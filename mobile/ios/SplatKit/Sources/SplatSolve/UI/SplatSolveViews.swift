// Companion Scan. The screens of the splat flow. The guidance, the capture HUD, the frame check and the training
// screen follow upstream Splatelier's app (Apache-2.0).

#if os(iOS)

import Capture
import SwiftUI
import UIKit

enum SplatTheme {
    /// Scan's night background and mint accent (the web app's --ci-bg and --ci-accent).
    static let background = Color(red: 0x04 / 255, green: 0x16 / 255, blue: 0x20 / 255)
    static let accent = Color(red: 0x72 / 255, green: 0xDD / 255, blue: 0xD4 / 255)
    static let onAccent = Color(red: 0x04 / 255, green: 0x16 / 255, blue: 0x20 / 255)
    static let text = Color(red: 0xEF / 255, green: 0xF0 / 255, blue: 0xF0 / 255)
    static let cardRadius: CGFloat = 16
}

private struct Card<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) { content }
            .padding()
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: SplatTheme.cardRadius, style: .continuous))
    }
}

private struct PrimaryButton: View {
    @Environment(\.isEnabled) private var isEnabled
    let title: String
    let symbol: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Label(title, systemImage: symbol).fontWeight(.semibold).frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .tint(SplatTheme.accent)
        // The dark label is for the mint fill; a disabled button has a dim one, where it cannot be read.
        .foregroundStyle(isEnabled ? SplatTheme.onAccent : SplatTheme.text.opacity(0.6))
        .controlSize(.large)
    }
}

struct SplatSolveRootView: View {
    @ObservedObject var model: SplatSolveModel

    var body: some View {
        ZStack {
            SplatTheme.background.ignoresSafeArea()
            switch model.screen {
            case .start, .requestingCamera: StartScreen(model: model)
            case .capturing, .finishing: CaptureScreen(model: model)
            case .review: ReviewScreen(model: model)
            case .solving: SolvingScreen(model: model)
            case .failed(let message): FailedScreen(model: model, message: message)
            }
        }
        .foregroundStyle(SplatTheme.text)
        .preferredColorScheme(.dark)
        .tint(SplatTheme.accent)
    }
}

// MARK: - Start

private struct StartScreen: View {
    @ObservedObject var model: SplatSolveModel
    @State private var sharing: SharedFiles?
    @State private var deleting: SplatRecord?
    @State private var confirmDiscardPending = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Walk round an object or a room. This iPhone trains a 3D Gaussian splat of it. Nothing is uploaded.")
                        .font(.subheadline)
                    tips
                    if let notice = model.notice { noticeCard(notice) }
                    if !SplatSolveSupport.isSupported {
                        Card { Label(SplatSolveSupport.unsupportedReason, systemImage: "exclamationmark.triangle.fill").font(.footnote) }
                    }
                    if let pending = model.pendingCapture {
                        pendingCard(pending)
                    } else if let failure = model.lastFailure {
                        failureCard(failure)
                    }
                    if model.supportsHighQuality { qualityPicker }
                    if model.screen == .requestingCamera {
                        ProgressView("Waiting for the camera…").frame(maxWidth: .infinity)
                    } else {
                        PrimaryButton(title: "Start capture", symbol: "record.circle") { model.startCapture() }
                            .disabled(!SplatSolveSupport.isSupported)
                    }
                    if !model.splats.isEmpty { library }
                }
                .padding()
            }
            .background(SplatTheme.background)
            .navigationTitle("Make a splat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { model.close() } }
            }
        }
        .sheet(item: $sharing) { ShareSheet(items: $0.urls) }
        .confirmationDialog("Delete this splat?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                if let record = deleting { model.delete(record) }
                deleting = nil
            }
        } message: {
            Text("Its files are removed from this iPhone. This cannot be undone.")
        }
    }

    private var qualityPicker: some View {
        VStack(alignment: .leading, spacing: 6) {
            Picker("Quality", selection: $model.quality) {
                Text("Standard").tag(SplatQuality.standard)
                Text("High").tag(SplatQuality.high)
            }
            .pickerStyle(.segmented)
            Text(model.quality == .high
                 ? "High keeps sharper photos and trains longer. It takes several times as long and the iPhone gets warm."
                 : "Standard trains quickly.")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    private var tips: some View {
        Card {
            Label("Keep it in view and go round it at several heights", systemImage: "arrow.triangle.2.circlepath")
            Label("Even light and textured surfaces work best", systemImage: "sun.max")
            Label("Shiny, glassy and plain white surfaces come out poorly", systemImage: "sparkles")
        }
        .font(.footnote)
    }

    private func noticeCard(_ notice: String) -> some View {
        Card {
            Label(notice, systemImage: "exclamationmark.circle").font(.footnote)
            if model.cameraRefused {
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .font(.footnote.weight(.semibold))
            }
        }
    }

    private func pendingCard(_ pending: PendingCapture.Item) -> some View {
        Card {
            Label("A capture was not finished", systemImage: "clock.arrow.circlepath").font(.headline)
            Text("\(pending.frameCount) frames, \(pending.date.formatted(date: .abbreviated, time: .shortened)). They are on this iPhone.")
                .font(.footnote)
            if let failure = model.lastFailure {
                Text("The last try stopped: \(failure.message)")
                    .font(.footnote).foregroundStyle(.orange)
            }
            HStack {
                Button("Make its splat") { model.resumePending() }
                    .buttonStyle(.borderedProminent).foregroundStyle(SplatTheme.onAccent)
                    .disabled(!SplatSolveSupport.isSupported)
                Button("Discard", role: .destructive) { confirmDiscardPending = true }
                    .buttonStyle(.bordered)
            }
        }
        .confirmationDialog("Discard the unfinished capture?", isPresented: $confirmDiscardPending, titleVisibility: .visible) {
            Button("Discard", role: .destructive) { model.discardPending() }
        } message: {
            Text("Its frames are deleted. This cannot be undone.")
        }
    }

    /// A solve that ended without a splat and left no capture to try again, so there is nothing else to say why.
    private func failureCard(_ failure: PendingCapture.Failure) -> some View {
        Card {
            Label("The last splat was not made", systemImage: "xmark.octagon").font(.headline)
            Text(failure.message).font(.footnote).textSelection(.enabled)
            Button("Dismiss") { model.dismissLastFailure() }
                .buttonStyle(.bordered)
        }
    }

    private var library: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Your splats").font(.headline)
            ForEach(model.splats) { record in
                Card {
                    HStack(spacing: 12) {
                        Thumbnail(store: model.store, record: record)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(record.createdAt.formatted(date: .abbreviated, time: .shortened)).font(.subheadline)
                            Text(detail(record)).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        Menu {
                            Button { model.view(record) } label: { Label("View", systemImage: "eye") }
                            Button { sharing = SharedFiles(urls: model.store.shareFiles(id: record.id)) } label: {
                                Label("Share", systemImage: "square.and.arrow.up")
                            }
                            Button(role: .destructive) { deleting = record } label: { Label("Delete", systemImage: "trash") }
                        } label: {
                            Image(systemName: "ellipsis.circle").imageScale(.large).frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("Actions for the splat of \(record.createdAt.formatted(date: .abbreviated, time: .shortened))")
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { model.view(record) }
            }
        }
    }

    private func detail(_ record: SplatRecord) -> String {
        let size = ByteCountFormatter.string(fromByteCount: model.store.size(id: record.id), countStyle: .file)
        return "\(record.gaussianCount.formatted()) Gaussians · \(record.frameCount) frames · \(size)"
    }
}

private struct Thumbnail: View {
    let store: SplatStore
    let record: SplatRecord

    var body: some View {
        Group {
            if let name = record.thumbnailFile,
               let image = UIImage(contentsOfFile: store.file(record, name).path), let cg = image.cgImage {
                Image(uiImage: UIImage(cgImage: cg, scale: 1, orientation: .turnedClockwise(record.thumbnailQuarterTurns)))
                    .resizable().scaledToFill()
            } else {
                Image(systemName: "cube.transparent").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(width: 56, height: 56)
        .background(.black.opacity(0.4))
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .accessibilityHidden(true)
    }
}

// MARK: - Capture

private struct CaptureScreen: View {
    @ObservedObject var model: SplatSolveModel
    @State private var confirmDiscard = false

    var body: some View {
        ZStack {
            if let session = model.captureSession {
                CapturePreviewView(captureSession: session) { model.captureFailed($0) }
                    .ignoresSafeArea()
            }
            VStack(spacing: 8) {
                HStack {
                    Button { confirmDiscard = true } label: {
                        Image(systemName: "xmark").font(.headline).frame(width: 44, height: 44)
                    }
                    .background(.ultraThinMaterial, in: Circle())
                    .accessibilityLabel("Discard capture")
                    .disabled(model.screen == .finishing)
                    Spacer()
                    hud
                }
                .padding(.horizontal)
                if let guidance { banner(guidance, symbol: "figure.walk.motion") }
                if model.thermalState == .serious || model.thermalState == .critical {
                    banner("The phone is hot. Finish the capture soon.", symbol: "thermometer.high")
                }
                Spacer()
                if model.screen == .finishing {
                    ProgressView("Finishing the capture…")
                        .padding().background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: SplatTheme.cardRadius))
                        .padding(.bottom, 24)
                } else {
                    Button(role: .destructive) { model.stopCapture() } label: {
                        Label("Stop", systemImage: "stop.circle.fill").fontWeight(.semibold).frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .tint(.red)
                    .padding()
                }
            }
            .animation(.easeInOut(duration: 0.2), value: guidance)
        }
        .confirmationDialog("Discard this capture?", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("Discard", role: .destructive) { model.discardCapture() }
        }
        .sensoryFeedback(.warning, trigger: model.diagnostics.cameraStill) { _, still in still }
    }

    private var hud: some View {
        let d = model.diagnostics
        return VStack(alignment: .trailing, spacing: 2) {
            HStack(spacing: 10) {
                Label("\(d.keptFrameCount)/\(model.settings.maxFrames)", systemImage: "photo.stack")
                    .foregroundStyle(d.keptFrameCount >= model.settings.maxFrames ? .orange : SplatTheme.text)
                    .accessibilityLabel("\(d.keptFrameCount) of at most \(model.settings.maxFrames) frames")
                Label(String(format: "%d:%02d", model.captureSeconds / 60, model.captureSeconds % 60), systemImage: "timer")
                if d.exposureLocked {
                    Image(systemName: "lock.fill").accessibilityLabel("Exposure and white balance locked")
                }
            }
            if d.qualityRejectedFrameCount > 0 {
                Text("\(d.qualityRejectedFrameCount) blurred or badly lit, skipped").foregroundStyle(.secondary)
            }
            Text(tracking(d.trackingStateDescription)).foregroundStyle(.secondary)
        }
        .font(.caption.monospacedDigit().weight(.semibold))
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .combine)
    }

    /// The session's tracking state (ARKitCaptureSession's strings) in words.
    private func tracking(_ state: String) -> String {
        switch state {
        case "limited(.initializing)", "idle": return "Starting: point at a textured surface"
        case "limited(.excessiveMotion)": return "Slow down"
        case "limited(.insufficientFeatures)": return "Needs more light or detail"
        case "limited(.relocalizing)": return "Finding its place again"
        case "notAvailable": return "Tracking unavailable"
        default: return state.hasPrefix("limited") ? "Tracking limited" : "Tracking"
        }
    }

    private var guidance: String? {
        let d = model.diagnostics
        guard model.screen == .capturing else { return nil }
        if d.keptFrameCount >= model.settings.maxFrames { return "Frame limit reached. Tap Stop to review." }
        guard d.trackingStateDescription == "normal" else { return nil }
        if d.cameraStill { return "If clear, move around the subject." }
        return model.captureCoach.cue
    }

    private func banner(_ text: String, symbol: String) -> some View {
        Label(text, systemImage: symbol)
            .font(.subheadline.bold())
            .foregroundStyle(.orange)
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(.ultraThinMaterial, in: Capsule())
    }
}

// MARK: - Review

private struct ReviewScreen: View {
    @ObservedObject var model: SplatSolveModel
    @State private var confirmDiscard = false

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Card {
                Label("Capture complete", systemImage: "checkmark.circle.fill").font(.headline).foregroundStyle(.green)
                if let notice = model.notice { Text(notice).font(.footnote).foregroundStyle(.orange) }
                if let summary = model.summary {
                    Text(summary.headline).font(.subheadline.monospacedDigit())
                    if let detail = summary.detail { Text(detail).font(.caption.monospacedDigit()).foregroundStyle(.secondary) }
                    Text("\(summary.views) views from different places").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                    if let refusal = summary.refusal {
                        Label(refusal, systemImage: "xmark.octagon.fill").font(.footnote).foregroundStyle(.orange)
                    } else if let warning = summary.warning {
                        Label(warning, systemImage: "exclamationmark.triangle.fill").font(.footnote).foregroundStyle(.yellow)
                    }
                } else {
                    HStack { ProgressView(); Text("Checking \(model.frameCount) frames…").font(.subheadline) }
                }
            }
            if model.summary?.refusal == nil {
                Text("Training runs on this iPhone: \(model.settings.iterations(frameCount: model.frameCount).formatted()) iterations, up to \((model.settings.gaussianCap / 1000))k Gaussians. Keep Scan open and, if you can, the phone out of the sun and unplugged from fast charging.")
                    .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            if model.lowPowerMode { LowPowerNotice() }
            Spacer()
            PrimaryButton(title: "Make the splat", symbol: "wand.and.stars") { model.makeSplat() }
                .disabled(model.summary == nil || model.summary?.refusal != nil)
            Button("Discard and capture again", role: .destructive) { confirmDiscard = true }
                .controlSize(.large)
        }
        .padding()
        .confirmationDialog("Discard this capture?", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("Discard", role: .destructive) { model.discardCapture() }
        } message: {
            Text("It is not saved until it is trained.")
        }
    }
}

private struct LowPowerNotice: View {
    var body: some View {
        Label("Low Power Mode is on, which slows training down.", systemImage: "battery.25percent")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.yellow)
    }
}

// MARK: - Solving

private struct SolvingScreen: View {
    @ObservedObject var model: SplatSolveModel
    @State private var confirmCancel = false

    var body: some View {
        VStack(spacing: 14) {
            ZStack {
                RoundedRectangle(cornerRadius: SplatTheme.cardRadius).fill(.black.opacity(0.35))
                if let preview = model.preview {
                    Image(uiImage: preview).resizable().scaledToFit()
                        .clipShape(RoundedRectangle(cornerRadius: SplatTheme.cardRadius))
                } else {
                    VStack(spacing: 8) {
                        Image(systemName: "cube.transparent").font(.title)
                        Text("The picture appears when training starts").font(.footnote)
                    }
                    .foregroundStyle(.secondary)
                }
            }
            .frame(maxHeight: .infinity)
            .overlay(alignment: .bottom) {
                Label("Keep Scan open", systemImage: "iphone")
                    .font(.caption.weight(.semibold)).foregroundStyle(.orange)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(.bottom, 10)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Preview of the model")
            if let thermal { Label(thermal, systemImage: "thermometer.high").font(.footnote.weight(.semibold)).foregroundStyle(.orange) }
            if model.lowPowerMode { LowPowerNotice() }
            Card {
                Text(model.stopping ? "Stopping…" : (model.progress?.stage.label ?? "Reading the frames")).font(.headline)
                ProgressView(value: model.fraction)
                HStack {
                    if let progress = model.progress, progress.stage == .training {
                        Text("iteration \(progress.iteration) of \(progress.iterations)")
                    }
                    Spacer()
                    Text("\(Int(model.fraction * 100))% · \(String(format: "%d:%02d", Int(model.elapsed) / 60, Int(model.elapsed) % 60))")
                }
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
            Button("Cancel", role: .destructive) { confirmCancel = true }
                .controlSize(.large)
                .disabled(model.stopping)
        }
        .padding()
        .confirmationDialog("Stop and discard this capture?", isPresented: $confirmCancel, titleVisibility: .visible) {
            Button("Stop and discard", role: .destructive) { model.cancelSolve() }
            Button("Keep training", role: .cancel) {}
        }
    }

    private var thermal: String? {
        switch model.throttle {
        case .paused: return "Paused until the phone cools down"
        case .throttled: return "Slowed down: the phone is hot"
        case .normal: return model.thermalState == .serious ? "The phone is warm" : nil
        }
    }
}

// MARK: - Failed

private struct FailedScreen: View {
    @ObservedObject var model: SplatSolveModel
    let message: String

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            Card {
                Label("The splat was not made", systemImage: "xmark.octagon.fill").font(.headline).foregroundStyle(.orange)
                Text(message).font(.caption).textSelection(.enabled)
                if model.pendingCapture != nil {
                    Text("The capture is kept on this iPhone. If it fails again, close Scan and open it again.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if model.pendingCapture != nil {
                PrimaryButton(title: "Try again", symbol: "arrow.clockwise") { model.resumePending() }
                Button("Discard the capture", role: .destructive) { model.discardPending() }
            }
            Button("Close") { model.close() }.controlSize(.large)
        }
        .padding()
    }
}

// MARK: - Sharing

private struct SharedFiles: Identifiable {
    let id = UUID()
    let urls: [URL]
}

private struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

#endif
