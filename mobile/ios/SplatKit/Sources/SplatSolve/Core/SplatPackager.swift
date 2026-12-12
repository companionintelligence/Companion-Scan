// Companion Scan. After training: the SPZ beside the PLY, and the record the app lists and shows the splat by.

import Foundation
import Trainer
import simd

enum SplatPackager {
    private struct Preview: Decodable {
        let viewmat: [Float]
    }

    /// The fewest Gaussians of the scene itself, outside the background shell every solve bakes in (6,000 of them), that
    /// make a splat. Below it training found nothing to build on, and a splat with nothing in it that looks finished is
    /// worse than an error. A real capture makes tens of thousands.
    static let minimumForeground = 1_000

    static func package(
        id: String, store: SplatStore, createdAt: Date, frameCount: Int, iterations: Int, duration: TimeInterval,
        minimumForeground: Int = SplatPackager.minimumForeground
    ) throws -> SplatRecord {
        // The PLY is in the usual 3DGS axes; SPZWriter converts from them.
        let table = try SplatTable.readPLY(url: store.url(id, "ply"))
        let foreground = table.count - table.backgroundCount
        guard foreground >= minimumForeground else {
            throw SplatSolver.Failure.emptySplat(foreground: foreground, minimum: minimumForeground)
        }
        try SplatExporter.write(table, format: .spz, to: store.url(id, "spz"))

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

extension SplatStore {
    /// An SPZ of splat `id`'s foreground alone, for showing it among the scan's own geometry. The background splats are
    /// a far shell around the whole capture, which a view from outside the room would see instead of the room. The
    /// splat's own PLY and SPZ keep them.
    public func writeForegroundSPZ(id: String, to destination: URL) throws {
        let table = try SplatTable.readPLY(url: url(id, "ply"))
        let n = table.count - table.backgroundCount
        let rest = table.restCoeffs * 3
        let foreground = SplatTable(
            positions: Array(table.positions[0..<(n * 3)]), logScales: Array(table.logScales[0..<(n * 3)]),
            quats: Array(table.quats[0..<(n * 4)]), logitOpacities: Array(table.logitOpacities[0..<n]),
            sh0: Array(table.sh0[0..<(n * 3)]), shRest: Array(table.shRest[0..<(n * rest)]),
            shDegree: table.shDegree)
        try SplatExporter.write(foreground, format: .spz, to: destination)
    }
}
