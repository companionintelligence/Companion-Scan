// Companion Scan. The crash-recovery copy of the capture being trained: raw frames and poses, saved before
// training and deleted when it finishes, as upstream Splatelier does. iOS can end the app for memory in the
// middle of a solve; the copy lets the person train again without capturing again. It is kept in Application
// Support, outside Documents, and out of backups. There is at most one.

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

    public func remove() {
        try? FileManager.default.removeItem(at: root)
    }
}
