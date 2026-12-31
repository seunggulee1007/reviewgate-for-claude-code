import Foundation
import Observation

// MARK: code-browser — docs/PROTOCOL.md §47: the user's "코드 탐색" — any file of the project opened read-only in the diff
// pane (Go to File ⌘P over `list_files`, `project_file`), and a search over the project (Find in Project ⇧⌘F,
// `project_search`) whose results open the file at their line.

/// The project file the diff pane shows, and the line to bring into view.
public struct CodeBrowserSelection: Sendable, Equatable {
    /// Repo-relative.
    public var path: String
    /// 1-based; nil = the top.
    public var line: Int?
    /// Bumped on every open, so asking for the same line again scrolls there again.
    public var tick: Int

    public init(path: String, line: Int?, tick: Int) {
        self.path = path
        self.line = line
        self.tick = tick
    }
}

/// The matches of one file, in line order.
public struct ProjectSearchGroup: Sendable, Equatable, Identifiable {
    public var path: String
    public var matches: [ProjectSearchMatch]
    public var id: String { path }

    public init(path: String, matches: [ProjectSearchMatch]) {
        self.path = path
        self.matches = matches
    }
}

public enum CodeBrowserText {
    /// Identifiers a row's "Find in Project" menu offers, at most this many.
    public static let identifierLimit = 8

    /// `path` as the repo-relative path `project_file` takes: an absolute path inside `root` (symlinks resolved on both
    /// sides, so `/tmp` and `/private/tmp` agree), or a relative one without `..`; nil for anything else.
    public static func relativePath(_ path: String, root: String) -> String? {
        var p = path.trimmingCharacters(in: .whitespacesAndNewlines)
        if p.hasPrefix("file://"), let url = URL(string: p), url.isFileURL { p = url.path }
        guard !p.isEmpty else { return nil }
        if p.hasPrefix("/") {
            let base = URL(fileURLWithPath: root).standardizedFileURL.resolvingSymlinksInPath().path
            let full = URL(fileURLWithPath: p).standardizedFileURL.resolvingSymlinksInPath().path
            let prefix = base.hasSuffix("/") ? base : base + "/"
            guard full.hasPrefix(prefix) else { return nil }
            p = String(full.dropFirst(prefix.count))
        }
        while p.hasPrefix("./") { p.removeFirst(2) }
        let parts = p.split(separator: "/", omittingEmptySubsequences: true)
        guard !parts.isEmpty, !parts.contains(".."), !parts.contains(".") else { return nil }
        return parts.joined(separator: "/")
    }

    /// What Go to File's field holds: a file name, maybe with `:line` or `:line:column` (as a compiler prints it), or
    /// `(Name.java:42)` as a Java stack trace does.
    public static func goToFileQuery(_ raw: String) -> (name: String, line: Int?) {
        var parts = raw.trimmingCharacters(in: CharacterSet(charactersIn: " \t()")).split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        var numbers: [Int] = []
        while parts.count > 1, numbers.count < 2, let last = parts.last, let n = Int(last), n > 0 {
            numbers.insert(n, at: 0)
            parts.removeLast()
        }
        return (parts.joined(separator: ":"), numbers.first)
    }

    /// The matches grouped by file, in the order git printed them.
    public static func groups(_ matches: [ProjectSearchMatch]) -> [ProjectSearchGroup] {
        var out: [ProjectSearchGroup] = []
        var index: [String: Int] = [:]
        for m in matches {
            if let i = index[m.path] {
                out[i].matches.append(m)
            } else {
                index[m.path] = out.count
                out.append(ProjectSearchGroup(path: m.path, matches: [m]))
            }
        }
        return out
    }

    /// The words of a code line worth searching the project for: identifiers of 3+ characters, the language keywords
    /// left out, each once, in order.
    public static func identifiers(in line: String, limit: Int = identifierLimit) -> [String] {
        var out: [String] = []
        var seen = Set<String>()
        var current = ""
        func flush() {
            defer { current = "" }
            guard current.count >= 3, let first = current.unicodeScalars.first, !CharacterSet.decimalDigits.contains(first),
                  !keywords.contains(current), seen.insert(current).inserted else { return }
            out.append(current)
        }
        for ch in line {
            if ch.isLetter && ch.isASCII || ch.isNumber && ch.isASCII || ch == "_" || ch == "$" {
                current.append(ch)
            } else {
                flush()
                if out.count >= limit { return out }
            }
        }
        flush()
        return Array(out.prefix(limit))
    }

    private static let keywords: Set<String> = [
        "abstract", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "double", "else",
        "enum", "export", "extends", "false", "final", "finally", "float", "for", "function", "if", "implements", "import", "instanceof",
        "int", "interface", "let", "long", "new", "null", "package", "private", "protected", "public", "return", "short", "static",
        "super", "switch", "synchronized", "this", "throw", "throws", "true", "try", "var", "void", "volatile", "while", "val",
        "fun", "func", "def", "self", "nil", "undefined", "async", "await", "type", "from", "struct", "override",
    ]

    /// "12 matches in 3 files", with what was left out.
    public static func summary(_ reply: ProjectSearchReply, files: Int) -> String {
        if reply.matches.isEmpty { return String(localized: "No matches", bundle: .module) }
        let base = String(localized: "\(reply.matches.count) matches in \(files) files", bundle: .module)
        if reply.timedOut { return base + " · " + String(localized: "stopped after 20 s", bundle: .module) }
        if reply.truncated { return base + " · " + String(localized: "only the first \(reply.matches.count)", bundle: .module) }
        return base
    }

    /// A regular expression the search cannot use: the engine's `invalid_regex` with its reason (JavaScript's or git's
    /// words), or — without one — a query the result rows cannot compile (`FindPattern.error`).
    public static func invalidRegex(_ reason: String? = nil) -> String {
        guard let reason, !reason.isEmpty else { return String(localized: "Invalid regex", bundle: .module) }
        return String(localized: "Invalid regex: \(reason)", bundle: .module)
    }

    /// A refusal of `project_file` / `project_search` in the user's words.
    public static func refusal(code: String?, fallback: String) -> String {
        switch code {
        case "file_not_found": String(localized: "The file is not in the project (any more)", bundle: .module)
        case "not_a_file": String(localized: "This is not a file", bundle: .module)
        case "invalid_path": String(localized: "This path is outside the project", bundle: .module)
        case "file_unreadable": String(localized: "The file could not be read", bundle: .module)
        case "no_project": String(localized: "Open a project first", bundle: .module)
        case "unknown_command": SessionToolsSupport.updateReason
        default: fallback
        }
    }

    static func message(_ error: Error) -> String {
        let client = error as? EngineClientError
        // `invalid_regex:<reason>`: the reason as the engine (JavaScript or git) words it.
        if client?.refusalCode == "invalid_regex", case let .refused(text, _, _, _)? = client {
            return invalidRegex(text.hasPrefix("invalid_regex:") ? String(text.dropFirst("invalid_regex:".count)) : text)
        }
        return refusal(code: client?.refusalCode, fallback: client?.userMessage ?? error.localizedDescription)
    }
}

extension FindPattern {
    /// §47: Find in Project's rows marked as the engine matched them. A whole word is the engine's (`project_search`): no
    /// letter, mark, digit or connector of any script on either side — ICU's `\b` of the find bars differs for a query
    /// that starts or ends with a non-word character (`(주문)`). With [W] the pattern's `query` is that wrapped expression.
    public static func projectSearch(_ raw: String, options: FindOptions) -> FindPattern {
        guard options.wholeWord else { return FindPattern(raw, options: options) }
        // The query alone first: wrapped, "a)(b" would pass as a valid pattern.
        let alone = FindPattern(raw, options: FindOptions(caseSensitive: options.caseSensitive, regex: options.regex))
        guard !alone.isEmpty, alone.error == nil else { return alone }
        let source = options.regex ? alone.query : NSRegularExpression.escapedPattern(for: alone.query)
        let word = #"[\p{L}\p{M}\p{N}\p{Pc}]"#
        return FindPattern("(?<!\(word))(?:\(closingQuote(source)))(?!\(word))", options: FindOptions(caseSensitive: options.caseSensitive, regex: true))
    }
}

/// The window's code browser: the file open in the diff pane and the project search.
@MainActor
@Observable
public final class CodeBrowserStore {
    /// Recently opened files Search Everywhere lists before anything is typed (§65.9), at most this many.
    public static let recentLimit = RecentFiles.limit

    /// The file the diff pane shows read-only; nil = the review.
    public private(set) var selection: CodeBrowserSelection?
    /// `selection`'s content once loaded (kept while a reload runs).
    public private(set) var file: ProjectFileReply?
    public private(set) var loadError: String?
    public private(set) var isLoading = false
    /// Newest first; kept per project (§65.9, `RecentFiles`) once `restoreRecent` named it.
    public private(set) var recentPaths: [String] = []
    /// Search Everywhere (§65.9: ⇧⇧; ⌘P opens it on Files) is shown, on `quickOpenTab`.
    public var quickOpenShown = false
    public var quickOpenTab: SearchEverywhereTab = .all
    /// Its "Include non-project files" (git-ignored files too); kept while the window lives.
    public var includeIgnored = false
    @ObservationIgnored private var recentKeeping: (project: String, defaults: UserDefaults)?
    /// Git-ignored files opened from Search Everywhere (a `.env`): never in Recent Files.
    @ObservationIgnored private var notRecent: Set<String> = []
    // The project search (the sidebar's Search tab).
    public var searchQuery = ""
    public var caseSensitive = false
    public var wholeWord = false
    /// The query is a regular expression (`project_search {regex: true}`).
    public var regex = false
    /// The last search's reply (for the query it names) and its matches by file.
    public private(set) var searchReply: ProjectSearchReply?
    public private(set) var searchGroups: [ProjectSearchGroup] = []
    public private(set) var isSearching = false
    public private(set) var searchError: String?
    /// `searchKey` of the search `searchReply` / `searchError` answer (the field's error is the current query's only).
    public private(set) var answeredKey: String?
    /// `searchError` while it answers the query and switches on now; nil once either changed (an earlier query's error
    /// never shows for this one, not while it waits to be searched either).
    public var currentSearchError: String? {
        answeredKey == Self.searchKey(query: searchQuery, caseSensitive: caseSensitive, wholeWord: wholeWord, regex: regex) ? searchError : nil
    }
    /// The rows' marks: the reply's query with the switches it was searched with (`FindPattern.projectSearch`), not the
    /// ones on now.
    public private(set) var searchPattern = FindPattern.none
    /// `searchKey` of the latest search, running or answered (the Search tab does not run it again when shown again).
    @ObservationIgnored public private(set) var searchedKey: String?
    /// Bumped to bring the Search tab forward and focus its field (⇧⌘F, a row's "Find in Project").
    public private(set) var searchPresentTick = 0
    @ObservationIgnored private var tick = 0
    @ObservationIgnored private var loadSeq = 0
    @ObservationIgnored private var searchSeq = 0

    public init() {}

    public var isOpen: Bool { selection != nil }

    /// Shows `path` (repo-relative) at `line`; loads it unless it is the file already shown.
    func open(_ path: String, line: Int?, using request: @escaping (EngineCommand) async throws -> EngineEvent) async {
        tick += 1
        selection = CodeBrowserSelection(path: path, line: line, tick: tick)
        noteRecent(path)
        if file?.path == path, loadError == nil { return }
        file = nil
        await load(path, using: request)
    }

    /// Reads the shown file again (Claude or an editor changed it); the old lines stay until the new ones arrive.
    func reload(using request: @escaping (EngineCommand) async throws -> EngineEvent) async {
        guard let path = selection?.path else { return }
        await load(path, using: request)
    }

    private func load(_ path: String, using request: (EngineCommand) async throws -> EngineEvent) async {
        loadSeq += 1
        let seq = loadSeq
        loadError = nil
        isLoading = true
        defer { if seq == loadSeq { isLoading = false } }
        do {
            let reply = try await request(.projectFile(path: path))
            guard seq == loadSeq, selection?.path == path else { return }
            guard case var .projectFile(r) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            r.path = path   // the disk may spell it another way (§83.2): it is the file that was asked for
            if r != file { file = r }
        } catch {
            // §65.9: a file that is gone leaves Recent Files.
            if (error as? EngineClientError)?.refusalCode == "file_not_found" { forgetRecent(path) }
            guard seq == loadSeq, selection?.path == path else { return }
            file = nil
            loadError = CodeBrowserText.message(error)
        }
    }

    /// Back to the review: the diff pane shows the selected changed file again.
    public func close() {
        loadSeq += 1
        selection = nil
        file = nil
        loadError = nil
        isLoading = false
    }

    /// What a search is for: the query and the three switches.
    public static func searchKey(query: String, caseSensitive: Bool, wholeWord: Bool, regex: Bool = false) -> String {
        "\(caseSensitive ? "C" : "c")\(wholeWord ? "W" : "w")\(regex ? "R" : "r")\(query)"
    }

    /// Runs `searchQuery` (an empty one clears the results); a reply to an older search is dropped.
    func search(using request: (EngineCommand) async throws -> EngineEvent) async {
        searchSeq += 1
        let seq = searchSeq
        let query = searchQuery
        let key = Self.searchKey(query: query, caseSensitive: caseSensitive, wholeWord: wholeWord, regex: regex)
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            searchReply = nil
            searchGroups = []
            searchError = nil
            searchedKey = nil
            answeredKey = nil
            searchPattern = .none
            isSearching = false
            return
        }
        isSearching = true
        searchedKey = key
        let sent = FindOptions(caseSensitive: caseSensitive, wholeWord: wholeWord, regex: regex)   // the switches may change meanwhile
        defer { if seq == searchSeq { isSearching = false } }
        do {
            let reply = try await request(.projectSearch(query: query, caseSensitive: sent.caseSensitive, wholeWord: sent.wholeWord, regex: sent.regex))
            guard seq == searchSeq else { return }
            guard case let .projectSearch(r) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            searchReply = r
            searchGroups = CodeBrowserText.groups(r.matches)
            searchError = nil
            answeredKey = key
            // A regex only when the engine searched it as one (an older engine ignores `regex`).
            searchPattern = .projectSearch(r.query, options: FindOptions(caseSensitive: sent.caseSensitive, wholeWord: sent.wholeWord, regex: r.regex))
        } catch {
            guard seq == searchSeq else { return }
            searchReply = nil
            searchGroups = []
            searchError = CodeBrowserText.message(error)
            searchedKey = nil
            answeredKey = key
            searchPattern = .none
        }
    }

    /// A row's "Find in Project": the word as a whole, case-sensitive identifier (never a regex); the Search tab comes forward.
    func prepareSearch(word: String) {
        searchQuery = word
        caseSensitive = true
        wholeWord = true
        regex = false
        searchPresentTick += 1
    }

    /// ⇧⌘F: the Search tab comes forward with its field focused.
    public func presentSearch() {
        searchPresentTick += 1
    }

    /// Search Everywhere on `tab` (§65.9).
    public func showSearchEverywhere(_ tab: SearchEverywhereTab = .all) {
        quickOpenTab = tab
        quickOpenShown = true
    }

    /// §65.9: `path` was opened — first in Recent Files (and kept for the project).
    public func noteRecent(_ path: String) {
        guard !notRecent.contains(path) else { return }
        recentPaths = RecentFiles.adding(path, to: recentPaths)
        if let keep = recentKeeping { RecentFiles.save(recentPaths, project: keep.project, defaults: keep.defaults) }
    }

    /// §65.9: `path` is git-ignored (Search Everywhere's "Include non-project files") — opened, never kept in Recent Files.
    public func keepOutOfRecent(_ path: String) {
        notRecent.insert(path)
        forgetRecent(path)
    }

    /// §65.9: `path` leaves Recent Files (it is gone, or ignored).
    public func forgetRecent(_ path: String) {
        guard recentPaths.contains(path) else { return }
        recentPaths.removeAll { $0 == path }
        if let keep = recentKeeping { RecentFiles.save(recentPaths, project: keep.project, defaults: keep.defaults) }
    }

    /// §65.9: the project's Recent Files from the last time, kept from now on.
    public func restoreRecent(project: String, defaults: UserDefaults) {
        recentKeeping = (project, defaults)
        recentPaths = RecentFiles.load(project: project, defaults: defaults)
    }

    /// The project changed or closed.
    public func reset() {
        close()
        recentPaths = []
        recentKeeping = nil
        notRecent = []
        quickOpenShown = false
        searchSeq += 1
        searchReply = nil
        searchGroups = []
        searchError = nil
        searchedKey = nil
        answeredKey = nil
        searchPattern = .none
        isSearching = false
    }
}

extension AppState {
    /// Opens a project file read-only in the diff pane, scrolled to `line` (1-based) — Go to File, a search result, and
    /// any link to a file (chat). `path` is repo-relative, or absolute inside the project; false when it is neither (or no
    /// project is open), nothing changes then.
    @discardableResult
    public func openProjectFile(path: String, line: Int? = nil) -> Bool {
        guard let root = projectInfo?.root, let rel = CodeBrowserText.relativePath(path, root: root) else { return false }
        // MARK: file-edit (§83): the file being edited only moves the caret; another one comes after the question.
        if let edited = fileEditor.file, edited.path == rel, edited.root == root {
            fileEditor.reveal(line ?? 1)
            return true
        }
        Task { [weak self] in
            guard let self, await self.mayLeaveEditor() else { return }
            await self.codeBrowser.open(rel, line: line.map { max(1, $0) }) { [weak self] cmd in
                guard let self else { throw EngineClientError.stopped }
                return try await self.reply(cmd)
            }
        }
        return true
    }

    /// Back to the review.
    public func closeProjectFile() {
        leavingEditor { [self] in codeBrowser.close() }   // MARK: file-edit (§83)
    }

    /// Reads the open project file again — under the editor once that closes: nobody sees it before, and drawing the rows of a long
    /// file again would hold up the typing.
    public func reloadProjectFile() async {
        if fileEditor.isOpen {
            fileEditor.whenClosed = { [weak self] in Task { await self?.reloadProjectFile() } }
            return
        }
        await codeBrowser.reload { [weak self] cmd in
            guard let self else { throw EngineClientError.stopped }
            return try await self.reply(cmd)
        }
    }

    /// Go to File's candidates: `list_files {filesOnly: true}` (§65.4: the basename's camel humps rank too; §65.9
    /// `includeIgnored`: git-ignored files too); an older engine ignores the flag, so the directories are left out here as well.
    public func quickOpenFiles(query: String, includeIgnored: Bool = false) async -> [FileItem] {
        guard projectInfo != nil, case let .files(_, _, items)? = try? await reply(.listFiles(query: query, limit: 50, filesOnly: true, includeIgnored: includeIgnored))
        else { return [] }
        return items.filter { !$0.isDirectory }
    }

    /// Runs the Search tab's query.
    public func searchProject() async {
        guard projectInfo != nil else { return }
        await codeBrowser.search { [weak self] cmd in
            guard let self else { throw EngineClientError.stopped }
            return try await self.reply(cmd)
        }
    }

    /// A row's "Find in Project" for `word`: the Search tab comes forward and searches it.
    public func searchProject(word: String) async {
        codeBrowser.prepareSearch(word: word)
        await searchProject()
    }
}
