// Companion Scan. After training: the SPZ beside the PLY, and the record the app lists and shows the splat by.

import Foundation
import Trainer
import simd

enum SplatPackager {
    private struct Preview: Decodable {
        let viewmat: [Float]
    }

    static func package(
        id: String, store: SplatStore, createdAt: Date, frameCount: Int, iterations: Int, duration: TimeInterval
    ) throws -> SplatRecord {
        // The PLY is in the usual 3DGS axes; SPZWriter converts from them.
        let table = try SplatTable.readPLY(url: store.url(id, "ply"))
        try SplatExporter.write(table, format: .spz, to: store.url(id, "spz"))

        let foreground = table.count - table.backgroundCount
        let bounds = SplatGeometry.foregroundBounds(positions: table.positions, count: foreground)
        let preview = (try? Data(contentsOf: store.url(id, "preview.json")))
            .flatMap { try? JSONDecoder().decode(Preview.self, from: $0) }
        let viewFrom = preview.flatMap { SplatGeometry.cameraCenter(viewmat: $0.viewmat) }
            .map(SplatGeometry.spzFromARKit)
        let center = bounds.map { SplatGeometry.spzFromPLY($0.center) } ?? .zero
        let hasThumbnail = FileManager.default.fileExists(atPath: store.url(id, "png").path)

        let record = SplatRecord(
            id: id,
            createdAt: createdAt,
            plyFile: "\(id).ply",
            spzFile: "\(id).spz",
            thumbnailFile: hasThumbnail ? "\(id).png" : nil,
            thumbnailQuarterTurns: preview.map { SplatGeometry.uprightQuarterTurns(viewmat: $0.viewmat) } ?? 1,
            gaussianCount: table.count,
            backgroundSplatCount: table.backgroundCount,
            frameCount: frameCount,
            iterations: iterations,
            durationSeconds: duration,
            center: [center.x, center.y, center.z],
            radius: bounds?.radius ?? 1,
            viewFrom: viewFrom.map { [$0.x, $0.y, $0.z] }
        )
        try store.save(record)
        return record
    }
}
