import Foundation
import Testing
@testable import ReviewGateCore

/// code-browser: any file of the project read-only, and the project search (docs/PROTOCOL.md §47).
@Suite @MainActor struct CodeBrowserTests {
    private func makeState() -> AppState {
        AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "CodeBrowserTests.\(UUID().uuidString)")!)
    }

    private func snapshot(seq: Int, root: String = "/repo") -> ReviewState {
        var s = ReviewState.empty
        s.seq = seq
        s.project = ProjectInfo(path: root, root: root, name: "repo", branch: "main", remoteURL: nil)
        return s
    }

    private func decode(_ json: String) throws -> EngineEvent {
        try JSONDecoder().decode(EngineEvent.self, from: Data(json.utf8))
    }

    private func json(_ command: EngineCommand) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as! [String: Any]
    }

    @Test func wireDecodesLenientlyAndCommandsEncode() throws {
        guard case let .projectFile(file) = try decode(#"{"type":"project_file","id":"r1","path":"src/A.java","lines":["a","b"],"isBinary":false,"truncated":true,"size":12}"#)
        else { Issue.record("not project_file"); return }
        #expect(file == ProjectFileReply(id: "r1", path: "src/A.java", lines: ["a", "b"], truncated: true, size: 12))
        #expect(EngineEvent.projectFile(file).replyId == "r1")
        let odd = try JSONDecoder().decode(ProjectFileReply.self, from: Data(#"{"path":"x","lines":"no","size":"big"}"#.utf8))
        #expect(odd.lines.isEmpty && odd.size == 0 && !odd.isBinary)

        guard case let .projectSearch(search) = try decode(#"{"type":"project_search","id":"r2","query":"cart","matches":[{"path":"a","line":3,"text":"x"},{"path":7}],"truncated":false,"timedOut":true}"#)
        else { Issue.record("not project_search"); return }
        #expect(search.matches == [ProjectSearchMatch(path: "a", line: 3, text: "x")])   // the odd element is dropped
        #expect(search.timedOut && !search.truncated)
        #expect(EngineEvent.projectSearch(search).replyId == "r2")

        let read = try json(.projectFile(path: "src/A.java"))
        #expect(read["type"] as? String == "project_file" && read["path"] as? String == "src/A.java")
        let find = try json(.projectSearch(query: "-n", caseSensitive: true))
        #expect(find["type"] as? String == "project_search" && find["query"] as? String == "-n" && find["caseSensitive"] as? Bool == true)
        #expect(find["wholeWord"] == nil && find["regex"] == nil && find["limit"] == nil)
        let pattern = try json(.projectSearch(query: "id \\d+", regex: true))
        #expect(pattern["regex"] as? Bool == true && pattern["query"] as? String == "id \\d+")
        #expect(try json(.projectSearch(query: "x", wholeWord: true, limit: 50))["limit"] as? Int == 50)
    }

    /// §83.1–83.2: the wire of a file's edit and its save.
    @Test func wireOfEditingAFile() throws {
        func edit(_ json: String) throws -> FileEditInfo? {
            guard case let .projectFile(file) = try decode(#"{"type":"project_file","path":"a","lines":[]"# + json + "}") else { return nil }
            return file.edit
        }
        #expect(try edit("") == nil)   // an engine before §83
        #expect(try edit(#","edit":{"version":"v1"}"#) == FileEditInfo(version: "v1"))
        #expect(try edit(#","edit":{"version":"v1","text":"a\r\n"}"#) == FileEditInfo(version: "v1", text: "a\r\n"))
        #expect(try edit(#","edit":{"blocked":"not_utf8"}"#) == FileEditInfo(blocked: .notUTF8))
        #expect(try edit(#","edit":{"blocked":"locked_by_mars"}"#) == FileEditInfo(blocked: .other("locked_by_mars")))

        guard case let .fileSaved(saved) = try decode(#"{"type":"file_saved","id":"r3","path":"a","version":"v2","size":3}"#)
        else { Issue.record("not file_saved"); return }
        #expect(saved == FileSavedReply(id: "r3", path: "a", version: "v2", size: 3) && EngineEvent.fileSaved(saved).replyId == "r3")

        let changed = try decode(#"{"type":"result","id":"r4","ok":false,"error":"file_changed_on_disk:a","code":"file_changed_on_disk","version":"v3"}"#)
        #expect(EngineClientError.refusal(of: changed) == .saveRefused(FileSaveRefusal(code: "file_changed_on_disk", version: "v3")))
        let blocked = try decode(#"{"type":"result","id":"r5","ok":false,"error":"file_not_editable:a","code":"file_not_editable","reason":"symlink"}"#)
        #expect(EngineClientError.refusal(of: blocked) == .saveRefused(FileSaveRefusal(code: "file_not_editable", reason: .symlink)))
        #expect(EngineClientError.refusal(of: blocked)?.refusalCode == "file_not_editable")

        let read = try json(.projectFile(path: "a", text: true))
        #expect(read["text"] as? Bool == true)
        #expect(try json(.projectFile(path: "a"))["text"] == nil)
        let save = try json(.saveFile(path: "a", text: "x\n", version: "v1"))
        #expect(save["type"] as? String == "save_file" && save["text"] as? String == "x\n" && save["version"] as? String == "v1" && save["overwrite"] == nil)
        #expect(try json(.saveFile(path: "a", text: "x", version: "v1", overwrite: "v3"))["overwrite"] as? String == "v3")
    }

    @Test func pathsBecomeRepoRelativeOrNothing() throws {
        #expect(CodeBrowserText.relativePath("/repo/src/A.java", root: "/repo") == "src/A.java")
        #expect(CodeBrowserText.relativePath("file:///repo/src/A.java", root: "/repo/") == "src/A.java")
        #expect(CodeBrowserText.relativePath("./src//A.java", root: "/repo") == "src/A.java")
        #expect(CodeBrowserText.relativePath("/elsewhere/A.java", root: "/repo") == nil)
        #expect(CodeBrowserText.relativePath("/repository/A.java", root: "/repo") == nil)
        #expect(CodeBrowserText.relativePath("../A.java", root: "/repo") == nil)
        #expect(CodeBrowserText.relativePath("  ", root: "/repo") == nil)
        #expect(CodeBrowserText.relativePath("/repo", root: "/repo") == nil)
        // /tmp is a symlink to /private/tmp: either spelling of a file inside the project is inside it.
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("cb-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let real = dir.resolvingSymlinksInPath().path
        #expect(CodeBrowserText.relativePath(real + "/A.java", root: dir.path) == "A.java")
        if real.hasPrefix("/private/") {
            #expect(CodeBrowserText.relativePath(String(real.dropFirst("/private".count)) + "/A.java", root: real) == "A.java")
        }
    }

    @Test func goToFileReadsALineAfterTheName() {
        #expect(CodeBrowserText.goToFileQuery("CartService") == ("CartService", nil))
        #expect(CodeBrowserText.goToFileQuery(" CartService.java:120 ") == ("CartService.java", 120))
        #expect(CodeBrowserText.goToFileQuery("src/A.ts:12:5") == ("src/A.ts", 12))
        #expect(CodeBrowserText.goToFileQuery("(CartService.java:42)") == ("CartService.java", 42))
        #expect(CodeBrowserText.goToFileQuery("A.java:") == ("A.java:", nil))
        #expect(CodeBrowserText.goToFileQuery("A.java:0") == ("A.java:0", nil))
        #expect(CodeBrowserText.goToFileQuery("") == ("", nil))
    }

    /// A regex reply says so (an older engine's never does); a refusal without a reason still reads as one.
    @Test func regexRepliesAndTheirRefusal() throws {
        #expect(CodeBrowserText.invalidRegex() != CodeBrowserText.invalidRegex("Unterminated group"))
        #expect(CodeBrowserText.invalidRegex("") == CodeBrowserText.invalidRegex())

        guard case let .projectSearch(reply) = try decode(#"{"type":"project_search","query":"a.c","regex":true,"matches":[],"truncated":false}"#)
        else { Issue.record("not project_search"); return }
        #expect(reply.regex)
        guard case let .projectSearch(old) = try decode(#"{"type":"project_search","query":"a.c","matches":[],"truncated":false}"#)
        else { Issue.record("not project_search"); return }
        #expect(!old.regex)   // an engine before regex search: the query was a fixed string
    }

    @Test func matchesGroupByFileAndLinesOfferTheirIdentifiers() {
        let matches = [ProjectSearchMatch(path: "a", line: 1, text: "x"), ProjectSearchMatch(path: "b", line: 2, text: "y"),
                       ProjectSearchMatch(path: "a", line: 9, text: "z")]
        #expect(CodeBrowserText.groups(matches) == [ProjectSearchGroup(path: "a", matches: [matches[0], matches[2]]),
                                                    ProjectSearchGroup(path: "b", matches: [matches[1]])])
        #expect(CodeBrowserText.identifiers(in: "    public CartDto findCart(Long cartId) { return cartRepository.findById(cartId); }")
                == ["CartDto", "findCart", "Long", "cartId", "cartRepository", "findById"])
        #expect(CodeBrowserText.identifiers(in: "// 장바구니 조회 id 42 x1 ab") == [])
        #expect(CodeBrowserText.identifiers(in: (1...20).map { "name\($0)" }.joined(separator: " ")).count == CodeBrowserText.identifierLimit)
        #expect(CodeBrowserText.summary(ProjectSearchReply(query: "q", matches: []), files: 0) == "No matches")
        let two = ProjectSearchReply(query: "q", matches: Array(matches.prefix(2)), truncated: true)
        #expect(CodeBrowserText.summary(two, files: 2).hasPrefix("2 matches in 2 files"))
        #expect(CodeBrowserText.refusal(code: "file_not_found", fallback: "x") != "x")
        #expect(CodeBrowserText.refusal(code: "unknown_command", fallback: "x") == SessionToolsSupport.updateReason)
        #expect(CodeBrowserText.refusal(code: "search_failed", fallback: "x") == "x")
        // The engine's own refusals reach the pane in words (search_failed keeps git's line).
        let failed = EngineClientError.refused("search_failed:fatal: bad pattern", code: "search_failed")
        #expect(CodeBrowserText.message(failed).hasSuffix("fatal: bad pattern") && !CodeBrowserText.message(failed).hasPrefix("search_failed"))
        #expect(CodeBrowserText.message(EngineClientError.refused("invalid_query", code: "invalid_query")) != "invalid_query")
    }

    @Test func openingLoadsOnceMovesTheLineAndPickingAReviewFileCloses() async {
        let app = makeState()
        var asked: [EngineCommand] = []
        app.replySink = { command in
            asked.append(command)
            guard case let .projectFile(path, _) = command else { throw EngineClientError.refused("unknown command", code: "unknown_command") }
            return .projectFile(ProjectFileReply(path: path, lines: ["one", "two", "three"], size: 14))
        }
        #expect(!app.openProjectFile(path: "src/A.java"))   // no project yet
        app.handle(.state(snapshot(seq: 1)))
        #expect(app.openProjectFile(path: "/repo/src/A.java", line: 2))
        await eventually { app.codeBrowser.file != nil }
        #expect(app.codeBrowser.selection?.path == "src/A.java" && app.codeBrowser.selection?.line == 2)
        #expect(app.codeBrowser.file?.lines.count == 3)
        #expect(asked == [.projectFile(path: "src/A.java")])
        let tick = app.codeBrowser.selection?.tick ?? 0

        // The same file at another line: no second read, a new tick so the pane scrolls again.
        #expect(app.openProjectFile(path: "src/A.java", line: 3))
        await eventually { (app.codeBrowser.selection?.tick ?? 0) > tick }
        #expect(app.codeBrowser.selection?.line == 3 && asked.count == 1)
        #expect(app.codeBrowser.recentPaths == ["src/A.java"])

        // A file picked in the Changes list shows its diff again.
        app.selectedPath = nil
        #expect(!app.codeBrowser.isOpen && app.codeBrowser.file == nil)
        #expect(!app.openProjectFile(path: "../outside"))
    }

    /// §83.2: the reply names the file as the disk spells it — another case, or a decomposed Korean name. It is the file that was
    /// asked for: the view waited for that one's path for ever.
    @Test func aFileTheDiskSpellsAnotherWayIsShown() async {
        for (asked, onDisk) in [("readme.md", "README.md"), ("src/\u{ac00}.ts", "src/\u{1100}\u{1161}.ts")] {
            let app = AppState(engineScript: "/nonexistent/sidecar.mjs", defaults: UserDefaults(suiteName: "CodeBrowserTests.\(UUID().uuidString)")!)
            app.replySink = { _ in .projectFile(ProjectFileReply(path: onDisk, lines: ["a"])) }
            app.handle(.state(snapshot(seq: 1)))
            #expect(app.openProjectFile(path: asked))
            await eventually { app.codeBrowser.file != nil }
            #expect(app.codeBrowser.file?.path == app.codeBrowser.selection?.path)
        }
    }

    @Test func aRefusalSaysWhyAndAnotherProjectClearsEverything() async {
        let app = makeState()
        app.replySink = { _ in throw EngineClientError.refused("file_not_found:src/Gone.java", code: "file_not_found") }
        app.handle(.state(snapshot(seq: 1)))
        await app.codeBrowser.open("src/Gone.java", line: nil) { try await app.reply($0) }
        #expect(app.codeBrowser.loadError == CodeBrowserText.refusal(code: "file_not_found", fallback: ""))
        #expect(app.codeBrowser.file == nil && app.codeBrowser.isOpen)
        app.codeBrowser.searchQuery = "cart"
        app.handle(.state(snapshot(seq: 2, root: "/other")))
        #expect(!app.codeBrowser.isOpen && app.codeBrowser.loadError == nil && app.codeBrowser.recentPaths.isEmpty)
    }

    @Test func searchKeepsTheNewestReplyAndAFindInProjectIsAWholeCaseSensitiveWord() async {
        let app = makeState()
        app.handle(.state(snapshot(seq: 1)))
        var asked: [EngineCommand] = []
        app.replySink = { command in
            asked.append(command)
            guard case let .projectSearch(query, _, _, _, _) = command else { throw EngineClientError.unexpectedReply("x") }
            return .projectSearch(ProjectSearchReply(query: query, matches: [ProjectSearchMatch(path: "a/B.java", line: 4, text: query),
                                                                             ProjectSearchMatch(path: "a/B.java", line: 8, text: query)]))
        }
        app.codeBrowser.searchQuery = "cart"
        await app.searchProject()
        #expect(asked == [.projectSearch(query: "cart")])
        #expect(app.codeBrowser.searchGroups.map(\.path) == ["a/B.java"] && app.codeBrowser.searchGroups[0].matches.count == 2)
        #expect(app.codeBrowser.searchedKey == CodeBrowserStore.searchKey(query: "cart", caseSensitive: false, wholeWord: false))
        let tick = app.codeBrowser.searchPresentTick
        await app.searchProject(word: "CartService")
        #expect(asked.last == .projectSearch(query: "CartService", caseSensitive: true, wholeWord: true))
        #expect(app.codeBrowser.searchPresentTick == tick + 1 && app.codeBrowser.searchReply?.query == "CartService")

        // An older reply arriving after a newer search is dropped.
        let gate = AsyncStream<Void>.makeStream()
        app.replySink = { command in
            guard case let .projectSearch(query, _, _, _, _) = command else { throw EngineClientError.unexpectedReply("x") }
            if query == "slow" { for await _ in gate.stream { break } }
            return .projectSearch(ProjectSearchReply(query: query, matches: [ProjectSearchMatch(path: query, line: 1, text: query)]))
        }
        app.codeBrowser.searchQuery = "slow"
        let slow = Task { await app.searchProject() }
        await eventually { app.codeBrowser.isSearching }
        app.codeBrowser.searchQuery = "fast"
        await app.searchProject()
        gate.continuation.yield()
        await slow.value
        #expect(app.codeBrowser.searchReply?.query == "fast" && !app.codeBrowser.isSearching)

        // Blank clears; a refusal says why.
        app.codeBrowser.searchQuery = "  "
        await app.searchProject()
        #expect(app.codeBrowser.searchReply == nil && app.codeBrowser.searchGroups.isEmpty)
        app.replySink = { _ in throw EngineClientError.refused("unknown command: project_search", code: "unknown_command") }
        app.codeBrowser.searchQuery = "x"
        await app.searchProject()
        #expect(app.codeBrowser.searchError == SessionToolsSupport.updateReason)

        // regex: on the wire, part of the key; the engine's invalid_regex shows its reason. A row's Find in Project turns it off.
        app.replySink = { command in
            asked.append(command)
            throw EngineClientError.refused("invalid_regex:Unterminated group", code: "invalid_regex")
        }
        app.codeBrowser.searchQuery = "("
        app.codeBrowser.regex = true
        await app.searchProject()
        #expect(asked.last == .projectSearch(query: "(", caseSensitive: true, wholeWord: true, regex: true))   // the switches Find in Project left on
        #expect(app.codeBrowser.searchError == CodeBrowserText.invalidRegex("Unterminated group"))
        #expect(app.codeBrowser.searchError?.contains("Unterminated group") == true && app.codeBrowser.searchReply == nil)
        #expect(CodeBrowserStore.searchKey(query: "a.c", caseSensitive: false, wholeWord: false, regex: true)
                != CodeBrowserStore.searchKey(query: "a.c", caseSensitive: false, wholeWord: false))
        app.codeBrowser.prepareSearch(word: "CartService")
        #expect(!app.codeBrowser.regex)
    }

    /// The rows are marked by the engine's whole-word rule (§47), not ICU's `\b` of the find bars.
    @Test func projectSearchPatternUsesTheEnginesWordRule() {
        let found = { (p: FindPattern, text: String) in p.ranges(in: text).map { String(text[$0]) } }
        let word = FindPattern.projectSearch("주문", options: FindOptions(wholeWord: true))
        #expect(found(word, "주문 x") == ["주문"] && found(word, "(주문)") == ["주문"])
        #expect(!word.matches("가주문나") && !word.matches("주문서") && !word.matches("foo_주문"))
        #expect(found(FindPattern.projectSearch("a|ab", options: FindOptions(wholeWord: true, regex: true)), "cab ab") == ["ab"])
        // A query that starts with a non-word character: the engine finds it after a blank, ICU's `\b` does not.
        #expect(found(FindPattern.projectSearch("(주문)", options: FindOptions(wholeWord: true)), "x (주문)") == ["(주문)"])
        #expect(FindPattern("(주문)", options: FindOptions(wholeWord: true)).ranges(in: "x (주문)").isEmpty)   // the find bars' rule, unchanged
        #expect(found(FindPattern.projectSearch("CART", options: FindOptions(wholeWord: true)), "a cart; cartId") == ["cart"])
        #expect(FindPattern.projectSearch("CART", options: FindOptions(caseSensitive: true, wholeWord: true)).ranges(in: "a cart").isEmpty)
        // The query alone is checked first; without [W] it is the plain pattern.
        #expect(FindPattern.projectSearch("a)(b", options: FindOptions(wholeWord: true, regex: true)).error != nil)
        let quoted = FindPattern.projectSearch(#"\Qa.c"#, options: FindOptions(wholeWord: true, regex: true))
        #expect(quoted.error == nil && found(quoted, "abc a.c xa.c") == ["a.c"])   // a `\Q` without `\E`: the engine's too
        let marked = FindPattern.projectSearch("\\Q\u{301}a", options: FindOptions(wholeWord: true, regex: true))
        #expect(marked.error == nil && marked.matches("x \u{301}a y"))   // a combining mark right after `\Q`
        #expect(FindPattern.projectSearch(" cart ", options: FindOptions()) == FindPattern(" cart ", options: FindOptions()))
        #expect(FindPattern.projectSearch("  ", options: FindOptions(wholeWord: true)).isEmpty)
        // A row's marks are bounded (the sidebar's FindBudget.rowLimit): a backtracking pattern gives up instead of stalling.
        var budget = FindBudget(.milliseconds(20))
        _ = FindPattern.projectSearch(#"(\w+\s?)*$"#, options: FindOptions(regex: true)).ranges(in: String(repeating: "word ", count: 80) + "!", budget: &budget)
        #expect(budget.gaveUp)
        var whole = FindBudget(FindBudget.rowLimit)
        #expect(FindPattern.projectSearch("주문", options: FindOptions(wholeWord: true)).ranges(in: "x 주문", budget: &whole).count == 1 && !whole.gaveUp)
    }

    /// The marks follow the switches the reply was searched with; the field's error is the current query's only.
    @Test func searchPatternAndErrorBelongToTheSearchTheyAnswer() async {
        let app = makeState()
        app.handle(.state(snapshot(seq: 1)))
        app.replySink = { command in
            guard case let .projectSearch(query, _, _, regex, _) = command else { throw EngineClientError.unexpectedReply("x") }
            if query == "((" { throw EngineClientError.refused("invalid_regex:missing closing parenthesis", code: "invalid_regex") }
            return .projectSearch(ProjectSearchReply(query: query, regex: regex, matches: [ProjectSearchMatch(path: "a", line: 1, text: "x 주문 가주문나")]))
        }
        let browser = app.codeBrowser
        browser.searchQuery = "주문"
        browser.wholeWord = true
        await app.searchProject()
        browser.wholeWord = false   // toggled after the reply: the rows still show what was searched
        #expect(browser.searchPattern.ranges(in: "x 주문 가주문나").count == 1)
        #expect(browser.answeredKey == CodeBrowserStore.searchKey(query: "주문", caseSensitive: false, wholeWord: true))

        browser.regex = true
        browser.searchQuery = "(("
        await app.searchProject()
        let key = CodeBrowserStore.searchKey(query: "((", caseSensitive: false, wholeWord: false, regex: true)
        #expect(browser.answeredKey == key && browser.searchError == CodeBrowserText.invalidRegex("missing closing parenthesis"))
        #expect(browser.searchPattern.isEmpty)
        #expect(browser.currentSearchError == browser.searchError)
        browser.caseSensitive = true   // another switch: another search, the error is not its
        #expect(browser.currentSearchError == nil)
        browser.caseSensitive = false
        browser.searchQuery = "("   // not searched (one character): the error above answers another query
        #expect(browser.answeredKey != CodeBrowserStore.searchKey(query: browser.searchQuery, caseSensitive: false, wholeWord: false, regex: true))
        #expect(browser.searchError != nil && browser.currentSearchError == nil)
        browser.searchQuery = ""
        await app.searchProject()
        #expect(browser.answeredKey == nil && browser.searchPattern.isEmpty)
    }
}
