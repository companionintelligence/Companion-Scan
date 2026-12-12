// Companion Scan. The crash-recovery copy of the capture being trained: raw frames and poses, saved before
// training and deleted when it finishes, as upstream Splatelier does. iOS can end the app for memory in the
// middle of a solve; the copy lets the person train again without capturing again. It is kept in Application
// Support, outside Documents, and out of backups. There is at most one. Beside it sits a short note of why the last
// solve of it ended without a splat, so the next launch can say so (`markFailed`, `lastFailure`).

import Capture
import Foundation

public struct PendingCapture: Sendable {
    public let root: URL

    public init(root: URL = PendingCapture.defaultRoot) {
        self.root = root
    }

    public static var defaultRoot: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("SplatSolve/pending", isDirectory: true)
    }

    public struct Item: Sendable, Equatable {
        public let url: URL
        public let frameCount: Int
        public let date: Date
    }

    /// Why a solve ended without a splat: an error it threw, or the GPU error that ended the app.
    public struct Failure: Sendable, Equatable, Codable {
        public let message: String
        public let date: Date

        public init(message: String, date: Date = Date()) {
            self.message = message
            self.date = date
        }
    }

    /// The longest message kept. The note is a line for the person, not a log.
    static let maxFailureCharacters = 500

    private var failureURL: URL { root.appendingPathComponent("last-solve-failed.json") }

    /// Where the next capture is saved. Removes any older one first.
    public func prepare() throws -> URL {
        remove()
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        SplatStore.excludeFromBackup(root)
        return root.appendingPathComponent("capture.dataset", isDirectory: true)
    }

    /// The saved capture, if a solve did not finish.
    public func item() -> Item? {
        let url = root.appendingPathComponent("capture.dataset", isDirectory: true)
        guard let info = try? CaptureDatasetStore.peek(at: url), info.frameCount > 0 else { return nil }
        let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date()
        return Item(url: url, frameCount: info.frameCount, date: date)
    }

    /// Writes down why the last solve ended, beside the recovery copy, replacing an earlier note. Best effort: the solve has
    /// failed already, and this may run as the app is about to end.
    public func markFailed(_ message: String, date: Date = Date()) {
        let fm = FileManager.default
        if !fm.fileExists(atPath: root.path) {
            guard (try? fm.createDirectory(at: root, withIntermediateDirectories: true)) != nil else { return }
            SplatStore.excludeFromBackup(root)
        }
        let failure = Failure(message: String(message.prefix(Self.maxFailureCharacters)), date: date)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(failure) else { return }
        try? data.write(to: failureURL, options: .atomic)
    }

    /// Why the last solve ended without a splat, if it wrote that down and the note is still there.
    public func lastFailure() -> Failure? {
        guard let data = try? Data(contentsOf: failureURL) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try? decoder.decode(Failure.self, from: data)
    }

    /// Removes the note and keeps the capture.
    public func clearFailure() {
        try? FileManager.default.removeItem(at: failureURL)
    }

    public func remove() {
        try? FileManager.default.removeItem(at: root)
    }
}
