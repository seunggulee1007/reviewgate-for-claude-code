import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §65.9: Search Everywhere — the wire's new fields, the tabs, the Classes tab's kinds, the All tab's groups,
/// the double Shift and the recent files kept per project.
@MainActor
struct SearchEverywhereTests {
    private func json(_ command: EngineCommand) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as! [String: Any]
    }

    private func defaults() -> UserDefaults { UserDefaults(suiteName: "SearchEverywhereTests.\(UUID().uuidString)")! }

    @Test func theWire() throws {
        #expect(try json(.listFiles(query: "env", limit: 50, filesOnly: true, includeIgnored: true)) as NSDictionary
            == ["type": "list_files", "query": "env", "limit": 50, "filesOnly": true, "includeIgnored": true])
        #expect(try json(.listFiles(query: "env", filesOnly: true))["includeIgnored"] == nil)
        #expect(try json(.workspaceSymbols(query: "Cart", limit: 100, kinds: SearchEverywhere.classKinds)) as NSDictionary
            == ["type": "workspace_symbols", "query": "Cart", "limit": 100, "kinds": ["class", "interface", "enum", "record", "annotation", "object", "type", "component"]])
        #expect(try json(.workspaceSymbols(query: "Cart", kinds: []))["kinds"] == nil)
        let item = try JSONDecoder().decode(FileItem.self, from: Data(#"{"path":"build/app.env","kind":"file","ignored":true}"#.utf8))
        #expect(item.ignored && !item.changed)
        #expect(try JSONDecoder().decode(FileItem.self, from: Data(#"{"path":"a.ts","kind":"file"}"#.utf8)).ignored == false)
    }

    @Test func tabsStepRoundTheEnds() {
        #expect(SearchEverywhereTab.allCases == [.all, .classes, .files, .symbols])
        #expect(SearchEverywhereTab.all.step(1) == .classes)
        #expect(SearchEverywhereTab.symbols.step(1) == .all)
        #expect(SearchEverywhereTab.all.step(-1) == .symbols)
    }

    @Test func theAllTabGroupsClassesFilesAndSymbols() {
        func sym(_ name: String, _ kind: String) -> WorkspaceSymbol {
            WorkspaceSymbol(NavSymbol(name: name, kind: DefinitionKind(rawValue: kind), path: "src/\(name).kt", line: 1, column: 1))
        }
        let symbols = [sym("CartService", "class"), sym("cartService", "field"), sym("CartRepo", "interface")] + (0..<12).map { sym("Cart\($0)", "class") }
        let groups = SearchEverywhere.allGroups(symbols: symbols, files: [FileItem(path: "src", kind: .dir), FileItem(path: "src/Cart.kt")])
        #expect(groups.classes.count == SearchEverywhere.allGroupMax)
        #expect(groups.classes.prefix(2).map(\.symbol.name) == ["CartService", "CartRepo"])
        #expect(groups.files.map(\.path) == ["src/Cart.kt"])
        #expect(groups.symbols.map(\.symbol.name) == ["cartService"])
        #expect(!SearchEverywhere.isClass(DefinitionKind(rawValue: "method")))
    }

    @Test func doubleShift() {
        var d = DoubleShiftDetector()
        func tap(_ at: TimeInterval) -> Bool {
            _ = d.shift(down: true, at: at)
            return d.shift(down: false, at: at + 0.05)
        }
        #expect(!tap(0))
        #expect(tap(0.2))
        #expect(!tap(0.4))
        #expect(tap(0.6))
        // too far apart; held too long
        #expect(!tap(10))
        #expect(!tap(10.5))
        d.reset()
        _ = d.shift(down: true, at: 20)
        let heldLong = d.shift(down: false, at: 20.5)
        #expect(!heldLong)
        #expect(!tap(20.6))
        // a key between the taps (the monitor resets)
        #expect(!tap(30))
        d.reset()
        #expect(!tap(30.2))
        #expect(tap(30.4))
    }

    @Test func recentFilesAreKeptPerProject() {
        let defaults = defaults()
        let a = CodeBrowserStore()
        a.restoreRecent(project: "/Users/dev/src/acme", defaults: defaults)
        a.noteRecent("a.kt")
        a.noteRecent("b.kt")
        a.noteRecent("a.kt")
        #expect(a.recentPaths == ["a.kt", "b.kt"])
        let again = CodeBrowserStore()
        again.restoreRecent(project: "/Users/dev/src/acme", defaults: defaults)
        #expect(again.recentPaths == ["a.kt", "b.kt"])
        let other = CodeBrowserStore()
        other.restoreRecent(project: "/Users/dev/src/other", defaults: defaults)
        #expect(other.recentPaths.isEmpty)
        var many: [String] = []
        for i in 0..<30 { many = RecentFiles.adding("f\(i)", to: many) }
        #expect(many.count == RecentFiles.limit && many.first == "f29")
        a.reset()
        a.noteRecent("c.kt")   // not kept once the project is gone
        #expect(RecentFiles.load(project: "/Users/dev/src/acme", defaults: defaults) == ["a.kt", "b.kt"])
    }

    @Test func ignoredAndGoneFilesLeaveRecentFiles() async {
        let defaults = defaults()
        let b = CodeBrowserStore()
        b.restoreRecent(project: "/Users/dev/src/acme", defaults: defaults)
        b.noteRecent("a.kt")
        b.noteRecent(".env")
        b.keepOutOfRecent(".env")   // opened from "Include non-project files": out, and not kept when it opens again
        b.noteRecent(".env")
        #expect(b.recentPaths == ["a.kt"])
        b.noteRecent("Gone.kt")
        await b.open("Gone.kt", line: nil) { _ in throw EngineClientError.refused("file_not_found:Gone.kt", code: "file_not_found") }
        #expect(b.recentPaths == ["a.kt"])
        #expect(RecentFiles.load(project: "/Users/dev/src/acme", defaults: defaults) == ["a.kt"])
        await b.open("a.kt", line: nil) { _ in throw EngineClientError.refused("file_unreadable:EACCES", code: "file_unreadable") }
        #expect(b.recentPaths == ["a.kt"])   // unreadable is not gone
    }

    @Test func searchEverywhereOpensOnATab() {
        let b = CodeBrowserStore()
        b.showSearchEverywhere(.classes)
        #expect(b.quickOpenShown && b.quickOpenTab == .classes)
    }
}
