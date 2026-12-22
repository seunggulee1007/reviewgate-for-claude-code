import Foundation
import Testing
@testable import ReviewGateCore

/// guide — docs/PROTOCOL.md §79–§81 on the Swift side: the examples decode, unknown values fall back, malformed elements are
/// dropped without failing an event or the snapshot, an older engine's JSON leaves every new field empty, and the new
/// commands and settings encode as the engine expects. No client behavior here — only the wire.
@Suite struct GuideWireTests {
    private func event(_ json: String) throws -> EngineEvent { try NDJSON.decode(EngineEvent.self, from: json) }

    private func json(_ command: EngineCommand, id: String? = nil) throws -> [String: Any] {
        let data = try NDJSON.encodeLine(EngineCommandEnvelope(id: id, command: command))
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func settingsJSON(_ settings: EngineSettings) throws -> [String: Any] {
        try json(.setSettings(settings))["settings"] as? [String: Any] ?? [:]
    }

    private static let repo: URL = {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { url.deleteLastPathComponent() }
        return url
    }()

    private func fixture(_ name: String) throws -> [String: Any] {
        let raw = try String(contentsOf: Self.repo.appendingPathComponent("engine/test/fixtures/wire/\(name)"), encoding: .utf8)
        return try #require(JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
    }

    private func string(_ object: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    /// The golden reviewing snapshot without any §79 / §81 field, with `change` applied to its JSON object.
    private func reviewing(_ change: (inout [String: Any]) -> Void = { _ in }) throws -> ReviewState {
        var object = try fixture("state.reviewing.json")
        if var gate = object["gate"] as? [String: Any] {
            gate["guide"] = nil
            object["gate"] = gate
        }
        if var files = object["changedFiles"] as? [[String: Any]] {
            for i in files.indices { files[i]["mechanical"] = nil }
            object["changedFiles"] = files
        }
        change(&object)
        return try NDJSON.decode(ReviewState.self, from: try string(object))
    }

    private func gate(_ object: inout [String: Any], guide: Any) {
        var gate = object["gate"] as? [String: Any] ?? [:]
        gate["guide"] = guide
        object["gate"] = gate
    }

    // MARK: §79 the guide event

    @Test func guideEventDecodesItsRunAndFile() throws {
        let ev = try event(##"""
        {"type":"guide","id":"g1","run":{"guideId":"gd-1a2b3c4d","status":"running","trigger":"user","paths":["api/OrderService.java","tools/sync.py"],"endTree":"b1","startedAt":"2026-12-07T08:00:00.000Z"},"file":{"path":"api/OrderService.java","blob":"9f1","language":"java","level":"check","summary":"주문을 취소하면 재고를 되돌려요.","blockCount":2,"riskCount":1,"syntaxCount":2,"guideId":"gd-1a2b3c4d","blocks":[{"start":60,"end":64,"level":"routine","does":"로그를 더했어요"},{"start":38,"end":46,"level":"risk","does":"재고를 되돌려요","risks":[{"line":44,"text":"재고 복구가 트랜잭션 밖이에요"},{"text":""},{"line":"x","text":"블록 전체에 대한 위험"}],"syntax":[{"term":"Optional","text":"값이 없을 수 있어요"},{"line":40,"term":"var","text":"타입을 값에서 알아내요"},{"term":"","text":"x"}]},{"end":3},"junk"]}}
        """##)
        guard case let .guide(reply) = ev else { Issue.record("not guide"); return }
        #expect(ev.replyId == "g1")
        #expect(reply.run.guideId == "gd-1a2b3c4d")
        #expect(reply.run.isRunning)
        #expect(reply.run.trigger == .user)
        #expect(reply.run.paths == ["api/OrderService.java", "tools/sync.py"])
        #expect(reply.run.endTree == "b1")
        let file = try #require(reply.file)
        #expect(file.path == "api/OrderService.java")
        #expect(file.head.language == "java")
        #expect(!file.head.known)
        #expect(file.head.level == .check)
        #expect(file.head.blob == "9f1")
        #expect(file.head.riskCount == 1)
        // Sorted by start; the block without a start and the string are dropped, the rest stay.
        #expect(file.blocks.map(\.start) == [38, 60])
        let risky = file.blocks[0]
        #expect(risky.level == .risk)
        #expect(risky.lines == 38...46)
        #expect(risky.risks == [GuideRisk(line: 44, text: "재고 복구가 트랜잭션 밖이에요"), GuideRisk(text: "블록 전체에 대한 위험")])
        #expect(risky.syntax == [GuideSyntax(term: "Optional", text: "값이 없을 수 있어요"), GuideSyntax(line: 40, term: "var", text: "타입을 값에서 알아내요")])
        #expect(file.blocks[1].does == "로그를 더했어요")
        #expect(file.blocks[1].risks.isEmpty)
    }

    @Test func endedAndNewerRunsFallBack() throws {
        guard case let .guide(failed) = try event(#"{"type":"guide","run":{"guideId":"gd-00000001","status":"failed","trigger":"auto","paths":[],"endTree":"b1","startedAt":"s","endedAt":"e","error":"superseded","costUSD":0.0123,"truncated":["db/big.sql"]}}"#)
        else { Issue.record("not guide"); return }
        #expect(failed.id == nil)
        #expect(failed.file == nil)
        #expect(failed.run.status == .failed)
        #expect(failed.run.error == "superseded")
        #expect(failed.run.costUSD == 0.0123)
        #expect(failed.run.truncated == ["db/big.sql"])
        // A newer engine's status and trigger, a malformed list and a malformed file: the run still decodes.
        guard case let .guide(newer) = try event(#"{"type":"guide","run":{"guideId":"gd-2","status":"paused","trigger":"cron","paths":"x"},"file":{"blob":"no path"}}"#)
        else { Issue.record("not guide"); return }
        #expect(newer.run.status == .running)
        #expect(newer.run.trigger == .auto)
        #expect(newer.run.paths.isEmpty)
        #expect(newer.file == nil)
        guard case let .guide(ended) = try event(#"{"type":"guide","run":{"guideId":"gd-3","status":"paused","endedAt":"e"}}"#)
        else { Issue.record("not guide"); return }
        #expect(ended.run.status == .done)
        // The engine always names the run.
        #expect(throws: (any Error).self) { try event(#"{"type":"guide","run":{"status":"done"}}"#) }
    }

    // MARK: §79 gate.guide and file_diff.guide

    @Test func gateGuideDecodesAndAnOlderEngineSendsNone() throws {
        let older = try reviewing()
        #expect(older.gate.guide == nil)
        let state = try reviewing { object in
            gate(&object, guide: [
                "run": ["guideId": "gd-1a2b3c4d", "status": "done", "trigger": "auto", "paths": ["README.md"], "endTree": "b1",
                        "startedAt": "s", "endedAt": "e", "costUSD": 0.02] as [String: Any],
                "queued": ["new.txt"], "missing": ["new.txt", 7] as [Any], "overview": ["첫 줄", "", "둘째 줄"],
                "order": ["new.txt", "README.md"],
                "files": [
                    ["path": "README.md", "blob": "9f1", "language": "markdown", "known": true, "level": "risk", "summary": "요약",
                     "blockCount": 2, "riskCount": 1, "syntaxCount": 0, "guideId": "gd-1a2b3c4d"] as [String: Any],
                    ["blob": "no path"],
                    ["path": "new.txt", "blob": "77", "level": "whatever", "summary": "", "blockCount": -3, "guideId": "gd-1a2b3c4d"] as [String: Any],
                ] as [Any],
            ] as [String: Any])
        }
        let guide = try #require(state.gate.guide)
        #expect(guide.run?.status == .done)
        #expect(guide.run?.costUSD == 0.02)
        #expect(guide.queued == ["new.txt"])
        #expect(guide.missing == ["new.txt"])
        #expect(guide.overview == ["첫 줄", "둘째 줄"])
        #expect(guide.order == ["new.txt", "README.md"])
        #expect(guide.files.map(\.path) == ["README.md", "new.txt"])
        let readme = try #require(guide.head(for: "README.md"))
        #expect(readme.known)
        #expect(readme.level == .risk)
        #expect(readme.language == "markdown")
        #expect(readme.riskCount == 1)
        let text = try #require(guide.head(for: "new.txt"))
        #expect(text.level == .routine)
        #expect(text.blockCount == 0)
        #expect(guide.head(for: "other.txt") == nil)
        // A guide of another shape never fails the snapshot.
        #expect(try reviewing { gate(&$0, guide: "soon") }.gate.guide == nil)
        // An empty one (no review): run nil, every list empty.
        let empty = try #require(try reviewing { gate(&$0, guide: ["run": NSNull(), "queued": [String](), "missing": [String](), "overview": [String](), "order": [String](), "files": [Any]()] as [String: Any]) }.gate.guide)
        #expect(empty == GuideState())
        #expect(!empty.starting)
        // §79.2: a start on its way.
        let starting = try #require(try reviewing { gate(&$0, guide: ["run": NSNull(), "queued": [String](), "missing": ["new.txt"], "overview": [String](), "order": [String](), "files": [Any](), "starting": true] as [String: Any]) }.gate.guide)
        #expect(starting.starting)
    }

    @Test func fileDiffCarriesTheFreshGuide() throws {
        var object = try fixture("file_diff.json")
        object["id"] = "f1"
        let older = try event(try string(object))
        guard case let .fileDiff(_, _, _, _, _, _, olderInfo) = older else { Issue.record("not file_diff"); return }
        #expect(olderInfo.guide == nil)
        object["guide"] = ["path": "README.md", "blob": "9f1", "level": "check", "summary": "요약", "blockCount": 1, "riskCount": 0,
                           "syntaxCount": 0, "guideId": "gd-1", "blocks": [["start": 2, "end": 1, "level": "check", "does": "한 줄을 더했어요"] as [String: Any]]] as [String: Any]
        guard case let .fileDiff(_, _, path, diff, _, _, info) = try event(try string(object)) else { Issue.record("not file_diff"); return }
        #expect(path == "README.md")
        #expect(!diff.hunks.isEmpty)
        let guide = try #require(info.guide)
        #expect(guide.head.guideId == "gd-1")
        #expect(guide.blocks == [GuideBlock(start: 2, end: 2, level: .check, does: "한 줄을 더했어요")])   // a reversed end reads as one line
        object["guide"] = 42
        guard case let .fileDiff(_, _, _, _, _, _, odd) = try event(try string(object)) else { Issue.record("not file_diff"); return }
        #expect(odd.guide == nil)
    }

    // MARK: §79 commands and settings

    @Test func guideCommandsAndSettingsEncode() throws {
        let all = try json(.guideStart(), id: "g1")
        #expect(all["type"] as? String == "guide_start")
        #expect(all["id"] as? String == "g1")
        #expect(all["paths"] == nil)
        #expect(all["rewrite"] == nil)
        let some = try json(.guideStart(paths: ["api/OrderService.java"], rewrite: true))
        #expect(some["paths"] as? [String] == ["api/OrderService.java"])
        #expect(some["rewrite"] as? Bool == true)
        let cancel = try json(.guideCancel(guideId: "gd-1a2b3c4d"))
        #expect(cancel["type"] as? String == "guide_cancel")
        #expect(cancel["guideId"] as? String == "gd-1a2b3c4d")

        let none = try settingsJSON(EngineSettings())
        #expect(none["guideAuto"] == nil && none["guideKnownLanguages"] == nil && none["guideKnownDetail"] == nil && none["uiLanguage"] == nil)
        var settings = EngineSettings()
        settings.guideAuto = false
        settings.guideKnownLanguages = ["java", "kotlin"]
        settings.guideKnownDetail = GuideKnownDetail.off.rawValue
        settings.uiLanguage = GuideUILanguage.of(appLanguage: "ko-KR").rawValue
        let encoded = try settingsJSON(settings)
        #expect(encoded["guideAuto"] as? Bool == false)
        #expect(encoded["guideKnownLanguages"] as? [String] == ["java", "kotlin"])
        #expect(encoded["guideKnownDetail"] as? String == "off")
        #expect(encoded["uiLanguage"] as? String == "ko")
        #expect(GuideUILanguage.of(appLanguage: "en-US") == .en)
        #expect(GuideUILanguage.of(appLanguage: nil) == .en)
    }

    @Test func levelsOrderAndTheLanguageTableMatchesTheEngine() throws {
        #expect(GuideLevel.routine < .check && GuideLevel.check < .risk)
        #expect(GuideLevel(lenient: "critical") == .routine)
        #expect(GuideLevel.allCases.max() == .risk)
        #expect(GuideLanguage.all.count == 33)
        #expect(Set(GuideLanguage.all.map(\.id)).count == GuideLanguage.all.count)
        #expect(GuideLanguage.named("csharp")?.name == "C#")
        #expect(GuideLanguage.named("cobol") == nil)
        // The engine's GUIDE_LANGUAGES: the same ids, names and extensions in the same order.
        let source = try String(contentsOf: Self.repo.appendingPathComponent("engine/src/protocol.ts"), encoding: .utf8)
        let row = try NSRegularExpression(pattern: #"\{ id: "([^"]+)", name: "([^"]+)", exts: \[([^\]]*)\]"#)
        let rows = row.matches(in: source, range: NSRange(source.startIndex..., in: source)).map { match in
            (1...3).map { String(source[Range(match.range(at: $0), in: source)!]) }
        }
        #expect(rows == GuideLanguage.all.map { [$0.id, $0.name, $0.extensions.map { "\"\($0)\"" }.joined(separator: ", ")] })
        // A file's language by its extension, as the engine's guideLanguageOf.
        #expect(GuideLanguage.of(path: "tools/sync.py")?.id == "python")
        #expect(GuideLanguage.of(path: "web/App.TSX")?.id == "typescript")
        #expect(GuideLanguage.of(path: "build.gradle")?.id == "groovy")
        #expect(GuideLanguage.of(path: ".py") == nil)
        #expect(GuideLanguage.of(path: "Makefile") == nil)
        #expect(GuideLanguage.of(path: "notes.") == nil)
        #expect(GuideLanguage.of(path: "a.b/README") == nil)
    }

    // MARK: §80 ask at the code

    @Test func inlineAnchorsRoundTripAndOlderAnchorsAreNotInline() throws {
        let anchor = SideAnchor(inlineAt: "api/OrderService.java", line: 42, side: .new, blob: "9f1")
        let data = try JSONEncoder().encode(anchor)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(object["inline"] as? Bool == true)
        #expect(object["blob"] as? String == "9f1")
        #expect(object["path"] as? String == "api/OrderService.java")
        #expect(object["line"] as? Int == 42)
        #expect(object["side"] as? String == "new")
        #expect(try JSONDecoder().decode(SideAnchor.self, from: data) == anchor)
        let plain = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(SideAnchor(path: "a.java", line: 3))) as? [String: Any])
        #expect(plain["inline"] == nil)
        #expect(plain["blob"] == nil)
        let odd = try JSONDecoder().decode(SideAnchor.self, from: Data(#"{"path":"a.java","inline":"yes","blob":""}"#.utf8))
        #expect(!odd.inline)
        #expect(odd.blob == nil)
        #expect(odd.path == "a.java")
    }

    // MARK: §81 review conveniences

    @Test func hunkLabelsAndClassesDecodeAndRoundTrip() throws {
        let hunks = try JSONDecoder().decode([DiffHunk].self, from: Data(##"""
        [{"id":0,"header":"@@ -38,7 +38,9 @@ public class OrderService {","lines":[],"label":{"name":"cancelOrder","kind":"method","container":"OrderService","line":40,"more":1}},
         {"id":1,"header":"@@ -1,3 +1,4 @@","lines":[],"mechanical":"import"},
         {"id":2,"header":"@@ -90,6 +88,0 @@","lines":[],"label":{"name":"legacyCancel","kind":"method","line":91,"side":"old","change":"removed"},"mechanical":"sorted"},
         {"id":3,"header":"@@ -5 +5 @@","lines":[],"label":{"kind":"method"}},
         {"id":4,"header":"@@ -9 +9 @@","lines":[],"label":{"name":"Builder","kind":"record","line":"x"},"mechanical":"whitespace"}]
        """##.utf8))
        #expect(hunks.count == 5)
        #expect(hunks[0].label == HunkLabel(name: "cancelOrder", kind: .method, container: "OrderService", line: 40, more: 1))
        #expect(hunks[0].mechanical == nil)
        #expect(hunks[1].label == nil)
        #expect(hunks[1].mechanical == .import)
        #expect(hunks[2].label == HunkLabel(name: "legacyCancel", kind: .method, line: 91, oldSide: true, change: .removed))
        #expect(hunks[2].mechanical == nil)   // a newer engine's class reads as none
        #expect(hunks[3].label == nil)   // no name, no line: no label (the hunk stays)
        #expect(hunks[4].label == nil)
        #expect(hunks[4].mechanical == .whitespace)
        let again = try JSONDecoder().decode([DiffHunk].self, from: JSONEncoder().encode(hunks))
        #expect(again == hunks)
        // A hunk from an older engine.
        let plain = try JSONDecoder().decode(DiffHunk.self, from: Data(#"{"id":7,"header":"@@ -1 +1 @@","lines":[]}"#.utf8))
        #expect(plain.label == nil && plain.mechanical == nil)
    }

    @Test func fileMechanicalAndUseLinesDecode() throws {
        let older = try reviewing()
        #expect(older.changedFiles.allSatisfy { $0.mechanical == nil })
        let state = try reviewing { object in
            var files = object["changedFiles"] as? [[String: Any]] ?? []
            files[0]["mechanical"] = "import"
            files[0]["uses"] = [
                ["path": "new.txt", "names": ["cancelOrder", "refund"], "lines": [42, 77], "usedAt": [12]] as [String: Any],
                ["path": "new.txt", "names": ["Order"], "lines": ["x"], "usedAt": [3]] as [String: Any],
            ]
            files[1]["mechanical"] = "folded"
            object["changedFiles"] = files
        }
        #expect(state.changedFiles[0].mechanical == .import)
        #expect(state.changedFiles[1].mechanical == nil)
        let uses = state.changedFiles[0].uses
        #expect(uses.count == 2)
        #expect(uses[0].lines == [42, 77])
        #expect(uses[0].usedAt == nil)   // not one per name
        #expect(uses[1].lines == nil)
        #expect(uses[1].usedAt == [3])
        let encoded = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(FileUse(path: "b.ts", names: ["f"], lines: [9]))) as? [String: Any])
        #expect(encoded["lines"] as? [Int] == [9])
        #expect(encoded["usedAt"] == nil)
    }
}
