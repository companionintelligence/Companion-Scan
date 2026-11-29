// Companion Scan. The splats made on this device: one folder per splat under a root such as Documents/splats.
//
//   <root>/<id>/<id>.ply             the trained splats, a standard 3DGS PLY in the usual 3DGS axes (Y down)
//   <root>/<id>/<id>.spz             the same splats as SPZ (Y up, as three.js viewers show it)
//   <root>/<id>/<id>.background.json the count of background splats at the end of both
//   <root>/<id>/<id>.png             a picture of the model, from its best view
//   <root>/<id>/<id>.preview.json    the camera of that picture
//   <root>/<id>/<id>.log             the processing log
//   <root>/<id>/<id>.json            SplatRecord, written last: a folder without it is not a finished splat
//
// The root is left out of iCloud and device backups: the splats stay on the device unless the person shares them.

import Foundation

public struct SplatRecord: Codable, Sendable, Equatable, Identifiable {
    public static let currentVersion = 1

    public var version: Int
    public var id: String
    public var createdAt: Date
    public var plyFile: String
    public var spzFile: String
    public var thumbnailFile: String?
    /// Clockwise quarter turns that show the thumbnail upright (it is stored in the camera sensor's orientation).
    public var thumbnailQuarterTurns: Int
    /// Rows in the PLY, background splats included.
    public var gaussianCount: Int
    public var backgroundSplatCount: Int
    public var frameCount: Int
    public var iterations: Int
    public var durationSeconds: Double
    /// Foreground bounds and a camera that saw the scene, in the SPZ file's coordinates (metres, Y up).
    public var center: [Float]
    public var radius: Float
    public var viewFrom: [Float]?

    public init(
        id: String, createdAt: Date, plyFile: String, spzFile: String, thumbnailFile: String?,
        thumbnailQuarterTurns: Int, gaussianCount: Int, backgroundSplatCount: Int, frameCount: Int,
        iterations: Int, durationSeconds: Double, center: [Float], radius: Float, viewFrom: [Float]?
    ) {
        self.version = Self.currentVersion
        self.id = id
        self.createdAt = createdAt
        self.plyFile = plyFile
        self.spzFile = spzFile
        self.thumbnailFile = thumbnailFile
        self.thumbnailQuarterTurns = thumbnailQuarterTurns
        self.gaussianCount = gaussianCount
        self.backgroundSplatCount = backgroundSplatCount
        self.frameCount = frameCount
        self.iterations = iterations
        self.durationSeconds = durationSeconds
        self.center = center
        self.radius = radius
        self.viewFrom = viewFrom
    }
}

public struct SplatStore: Sendable {
    public let root: URL

    public init(root: URL = SplatStore.defaultRoot) {
        self.root = root
    }

    /// Documents/splats.
    public static var defaultRoot: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("splats", isDirectory: true)
    }

    /// A name that is one folder under the root: letters, digits, dashes and underscores.
    public static func isValidID(_ id: String) -> Bool {
        id.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$", options: .regularExpression) != nil
    }

    /// "splat-20261129-081500" in the device's time zone.
    public static func makeID(date: Date = Date(), timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        return "splat-" + formatter.string(from: date)
    }

    public func folder(_ id: String) -> URL {
        precondition(Self.isValidID(id), "invalid splat id")
        return root.appendingPathComponent(id, isDirectory: true)
    }

    public func url(_ id: String, _ pathExtension: String) -> URL {
        folder(id).appendingPathComponent("\(id).\(pathExtension)")
    }

    /// Creates the folder of a new splat, and keeps the root out of backups. Returns an id no splat has yet.
    public func makeFolder(date: Date = Date()) throws -> String {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        Self.excludeFromBackup(root)
        let base = Self.makeID(date: date)
        var id = base
        var n = 2
        while FileManager.default.fileExists(atPath: folder(id).path) {
            id = "\(base)-\(n)"
            n += 1
        }
        try FileManager.default.createDirectory(at: folder(id), withIntermediateDirectories: false)
        return id
    }

    public func save(_ record: SplatRecord) throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(record).write(to: url(record.id, "json"), options: .atomic)
    }

    public func record(id: String) -> SplatRecord? {
        guard Self.isValidID(id), let data = try? Data(contentsOf: url(id, "json")) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard let record = try? decoder.decode(SplatRecord.self, from: data),
              record.id == id, record.version == SplatRecord.currentVersion,
              FileManager.default.fileExists(atPath: file(record, record.plyFile).path)
        else { return nil }
        return record
    }

    /// Finished splats, newest first.
    public func list() -> [SplatRecord] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        return names.compactMap { record(id: $0) }.sorted { $0.createdAt > $1.createdAt }
    }

    /// A file of a record. The name must be a plain file name.
    public func file(_ record: SplatRecord, _ name: String) -> URL {
        folder(record.id).appendingPathComponent((name as NSString).lastPathComponent)
    }

    /// The files to share: the PLY and the SPZ.
    public func shareFiles(id: String) -> [URL] {
        guard let record = record(id: id) else { return [] }
        return [record.plyFile, record.spzFile]
            .map { file(record, $0) }
            .filter { FileManager.default.fileExists(atPath: $0.path) }
    }

    /// Bytes of the files of a splat.
    public func size(id: String) -> Int64 {
        guard Self.isValidID(id),
              let names = try? FileManager.default.contentsOfDirectory(atPath: folder(id).path) else { return 0 }
        return names.reduce(0) { total, name in
            let attributes = try? FileManager.default.attributesOfItem(atPath: folder(id).appendingPathComponent(name).path)
            return total + ((attributes?[.size] as? NSNumber)?.int64Value ?? 0)
        }
    }

    public func delete(id: String) throws {
        guard Self.isValidID(id) else { return }
        try FileManager.default.removeItem(at: folder(id))
    }

    static func excludeFromBackup(_ url: URL) {
        var url = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }
}
