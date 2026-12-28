// swiftc mobile/ios/App/App/KeptModels.swift mobile/ios/Tests/KeptModelsTests.swift -o /tmp/check-kept && /tmp/check-kept
import Foundation

@main
enum KeptModelsTests {
    static func rejected(_ body: () throws -> Void) {
        do { try body(); fatalError("Expected the operation to fail") } catch {}
    }

    static func main() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? fm.removeItem(at: root) }
        let model = "scan.glb"
        let room = "scan.roomplan.json"
        let pair = [model, room]
        let staging = root.appendingPathComponent(".writing-scan")
        let json = Data("{}".utf8)
        let glb = Data("glTF".utf8)
        var store = KeptModels(directory: root)
        func expectNames(_ expected: [String]) throws {
            let names = try store.list().compactMap { $0["name"] as? String }.sorted()
            precondition(names == expected.sorted())
        }

        // Old flat saves survive all failures below and remain shareable and deletable.
        try expectNames([])
        let legacy = ["old.glb", "old.roomplan.json"]
        try glb.write(to: root.appendingPathComponent(legacy[0]))
        try json.write(to: root.appendingPathComponent(legacy[1]))
        try expectNames(legacy)
        rejected { try store.write(glb, to: legacy[0], index: 0, last: true, paired: false) }
        rejected { try store.write(json, to: legacy[1], index: 0, last: true, paired: true) }
        rejected { try store.write(json, to: "../scan.roomplan.json", index: 0, last: true, paired: true) }
        rejected { try store.write(glb, to: "scan.glb\n", index: 0, last: true, paired: false) }
        rejected { try store.delete([legacy[0], room]) }

        // Interrupt both during RoomPlan and in between the two files. Restart the storage object
        // with no knowledge of prior writes, just as the next process would after termination.
        for last in [false, true] {
            try store.write(json, to: room, index: 0, last: last, paired: true)
            try expectNames(legacy)
            rejected { _ = try store.share(pair) }
            store = KeptModels(directory: root)
            try expectNames(legacy)
            precondition(!fm.fileExists(atPath: staging.path))
            rejected { try store.write(glb, to: model, index: 0, last: true, paired: true) }
        }
        // Make the model destination unwritable after the room made it to disk.
        try store.write(json, to: room, index: 0, last: true, paired: true)
        try fm.createDirectory(at: staging.appendingPathComponent(model), withIntermediateDirectories: false)
        rejected { try store.write(glb, to: model, index: 0, last: true, paired: true) }
        precondition(!fm.fileExists(atPath: staging.path))
        try expectNames(legacy)
        rejected { _ = try store.share(pair) }

        // A skipped chunk, or suddenly dropping the paired flag, must never commit a model.
        try store.write(json, to: room, index: 0, last: true, paired: true)
        rejected { try store.write(glb, to: model, index: 0, last: true, paired: false) }
        try store.write(json, to: room, index: 0, last: true, paired: true)
        try store.write(glb, to: model, index: 0, last: false, paired: true)
        rejected { try store.write(glb, to: model, index: 2, last: true, paired: true) }
        try expectNames(legacy)
        try store.write(json, to: room, index: 0, last: true, paired: true)
        try store.delete(pair)
        rejected { try store.write(glb, to: model, index: 0, last: true, paired: true) }
        try store.write(json, to: room, index: 0, last: true, paired: true)
        try fm.removeItem(at: staging.appendingPathComponent(room))
        rejected { try store.write(glb, to: model, index: 0, last: true, paired: true) }
        try expectNames(legacy)

        // Interleave a standalone save and inspect the final share URLs after a restart.
        try store.write(json.prefix(1), to: room, index: 0, last: false, paired: true)
        try store.write(json.suffix(1), to: room, index: 1, last: true, paired: true)
        try store.write(glb.prefix(2), to: model, index: 0, last: false, paired: true)
        try store.write(glb, to: "single.glb", index: 0, last: true, paired: false)
        try expectNames(legacy + ["single.glb"])
        rejected { _ = try store.share(pair) }
        try store.write(glb.suffix(2), to: model, index: 1, last: true, paired: true)
        store = KeptModels(directory: root)
        try expectNames(legacy + ["single.glb"] + pair)
        rejected { try store.write(glb, to: model, index: 0, last: true, paired: false) }
        rejected { _ = try store.share([model, legacy[1]]) }
        for names in [pair, legacy, ["single.glb", "single.roomplan.json"]] {
            let urls = try store.share(names)
            let contents = try urls.map { try Data(contentsOf: $0) }
            precondition(contents == (names[0] == "single.glb" ? [glb] : [glb, json]))
            try store.delete(names)
            rejected { _ = try store.share(names) }
            precondition(urls.allSatisfy { !fm.fileExists(atPath: $0.path) })
        }
        try expectNames([])
        print("KeptModelsTests passed")
    }
}
