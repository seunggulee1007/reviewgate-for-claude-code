import Foundation
import Testing
@testable import ReviewGateCore

/// file-tree: the folder tree on the wire — `list_dir`, its `dir` reply and `state.files.treeVersion` (docs/PROTOCOL.md §84).
@Suite struct FileTreeTests {
    private static let fixtures: URL = {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { url.deleteLastPathComponent() }   // Tests/ReviewGateCoreTests/<file> → repo root
        return url.appendingPathComponent("engine/test/fixtures/wire")
    }()

    private func decode(_ json: String) throws -> EngineEvent {
        try JSONDecoder().decode(EngineEvent.self, from: Data(json.utf8))
    }

    private func json(_ command: EngineCommand) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as? [String: Any])
    }

    @Test func listDirEncodes() throws {
        let root = try json(.listDir(path: ""))
        #expect(root["type"] as? String == "list_dir" && root["path"] as? String == "")
        #expect(try json(.listDir(path: "src/main"))["path"] as? String == "src/main")
    }

    @Test func dirReplyDecodes() throws {
        guard case let .dir(reply) = try decode(#"""
            {"type":"dir","id":"r1","path":"src","entries":[{"name":"main","kind":"dir"},{"name":"A.java","kind":"file"}],
             "truncated":false,"total":2,"treeVersion":7}
            """#)
        else { Issue.record("not dir"); return }
        #expect(reply == DirReply(id: "r1", path: "src", entries: [DirEntry(name: "main", kind: .dir), DirEntry(name: "A.java")],
                                  total: 2, treeVersion: 7))
        #expect(reply.entries.first?.isDirectory == true)
        #expect(EngineEvent.dir(reply).replyId == "r1")
    }

    @Test func dirReplyDecodesLeniently() throws {
        guard case let .dir(reply) = try decode(#"""
            {"type":"dir","path":"","entries":[{"name":"a","kind":"socket"},{"kind":"dir"},{"name":"b","kind":"dir"}],
             "truncated":true,"total":"many"}
            """#)
        else { Issue.record("not dir"); return }
        // An unknown kind reads as a file, an entry without a name is dropped; a missing / odd number falls back.
        #expect(reply.entries == [DirEntry(name: "a", kind: .file), DirEntry(name: "b", kind: .dir)])
        #expect(reply.truncated && reply.total == 2 && reply.treeVersion == 0 && reply.id == nil)
    }

    @Test func stateCarriesTreeVersion() throws {
        let text = try String(contentsOf: Self.fixtures.appendingPathComponent("state.reviewing.json"), encoding: .utf8)
        let reviewing = try NDJSON.decode(ReviewState.self, from: text)
        #expect(reviewing.files == FileTreeState(treeVersion: 1_700_000_000_002))   // the test engine's clock + 2 bumps
        // An older engine (and no project) sends none.
        let initial = try NDJSON.decode(ReviewState.self, from: try String(contentsOf: Self.fixtures.appendingPathComponent("state.initial.json"), encoding: .utf8))
        #expect(initial.files == nil)
        #expect(ReviewState.empty.files == nil)
        let odd = try JSONDecoder().decode(FileTreeState.self, from: Data(#"{"treeVersion":"x"}"#.utf8))
        #expect(odd.treeVersion == 0)
    }
}
