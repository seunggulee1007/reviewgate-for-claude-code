import Foundation

// MARK: guide — docs/PROTOCOL.md §79 (the guide), §80 (ask at the code), §81 (review conveniences): the wire types of
// engine/src/protocol.ts. Types only. Every decoder is lenient — a missing or odd field defaults, an unknown enum value falls
// back, one malformed element is dropped and never the list — so neither a newer nor an older engine breaks an event.

// MARK: - §79 The guide

/// §79: how careful to be — nothing notable, read carefully, likely a bug / data loss / a security hole / a breaking change.
/// Unknown values read as `routine`.
public enum GuideLevel: String, Sendable, Hashable, CaseIterable, Comparable {
    case routine, check, risk

    init(lenient raw: String?) { self = raw.flatMap(GuideLevel.init(rawValue:)) ?? .routine }

    private var rank: Int {
        switch self {
        case .routine: 0
        case .check: 1
        case .risk: 2
        }
    }

    public static func < (a: GuideLevel, b: GuideLevel) -> Bool { a.rank < b.rank }
}

/// §79 `settings.guideKnownDetail` (`EngineSettings.guideKnownDetail` carries the raw value).
public enum GuideKnownDetail: String, Sendable, Hashable, CaseIterable {
    /// Summary, level and risks — the engine's default, also for an unknown value.
    case risks
    /// No guide at all for a file in a known language.
    case off
}

/// §79 `settings.uiLanguage`: the language the guide is written in (`EngineSettings.uiLanguage` carries the raw value).
public enum GuideUILanguage: String, Sendable, Hashable {
    case ko, en

    /// `ko` when the app's language starts with "ko", else `en` (§79.7).
    public static func of(appLanguage: String?) -> GuideUILanguage {
        (appLanguage ?? "").lowercased().hasPrefix("ko") ? .ko : .en
    }
}

public enum GuideRunStatus: String, Sendable, Hashable { case running, done, failed, cancelled }

/// §79: `auto` — started by a collection (`settings.guideAuto`); `user` — `guide_start`. Unknown values read as `auto`.
public enum GuideTrigger: String, Sendable, Hashable { case auto, user }

/// §79: a concrete risk of a block; `line` a new-side (B) line inside the block (nil: about the whole block).
public struct GuideRisk: Sendable, Hashable, Decodable {
    public var line: Int?
    public var text: String

    public init(line: Int? = nil, text: String) {
        self.line = line
        self.text = text
    }

    private enum CodingKeys: String, CodingKey { case line, text }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let text = lenientValue(String.self, c, .text), !text.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .text, in: c, debugDescription: "a guide risk without its text")
        }
        self.init(line: lenientValue(Int.self, c, .line).flatMap { $0 > 0 ? $0 : nil }, text: text)
    }
}

/// §79: an idiom explained for a reader of the user's languages (never in a file of a known language); `line` a new-side (B)
/// line inside the block where the term is used (nil: about the whole block — a guide written before notes had lines).
public struct GuideSyntax: Sendable, Hashable, Decodable {
    public var line: Int?
    public var term: String
    public var text: String

    public init(line: Int? = nil, term: String, text: String) {
        self.line = line
        self.term = term
        self.text = text
    }

    private enum CodingKeys: String, CodingKey { case line, term, text }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let term = lenientValue(String.self, c, .term), !term.isEmpty,
              let text = lenientValue(String.self, c, .text), !text.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .term, in: c, debugDescription: "a syntax note without its term or text")
        }
        self.init(line: lenientValue(Int.self, c, .line).flatMap { $0 > 0 ? $0 : nil }, term: term, text: text)
    }
}

/// §79: one hunk (or logical group of hunks) of a file's guide, on new-side (B) lines `start` … `end`.
public struct GuideBlock: Sendable, Hashable, Decodable {
    public var start: Int
    public var end: Int
    public var level: GuideLevel
    /// One line: what the block does (nil for a file in a known language).
    public var does: String?
    public var risks: [GuideRisk]
    public var syntax: [GuideSyntax]

    public init(start: Int, end: Int, level: GuideLevel = .routine, does: String? = nil, risks: [GuideRisk] = [], syntax: [GuideSyntax] = []) {
        self.start = start
        self.end = max(start, end)
        self.level = level
        self.does = does
        self.risks = risks
        self.syntax = syntax
    }

    /// `start ... end`
    public var lines: ClosedRange<Int> { start...end }

    private enum CodingKeys: String, CodingKey { case start, end, level, does, risks, syntax }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let start = lenientValue(Int.self, c, .start), start > 0 else {
            throw DecodingError.dataCorruptedError(forKey: .start, in: c, debugDescription: "a guide block without its start line")
        }
        self.init(start: start, end: lenientValue(Int.self, c, .end) ?? start, level: GuideLevel(lenient: lenientValue(String.self, c, .level)),
                  does: lenientValue(String.self, c, .does).flatMap { $0.isEmpty ? nil : $0 },
                  risks: lenientElements(GuideRisk.self, c, .risks), syntax: lenientElements(GuideSyntax.self, c, .syntax))
    }
}

/// §79: one file's guide without its blocks (`gate.guide.files[]`).
public struct GuideFileHead: Sendable, Hashable, Decodable {
    public var path: String
    /// The B content it describes (`changedFiles[].blob`).
    public var blob: String
    /// §79.6 `GuideLanguage.id` of the file (nil: its extension is not in the table).
    public var language: String?
    /// Written as a file in a known language: summary, level and risks only.
    public var known: Bool
    public var level: GuideLevel
    public var summary: String
    public var blockCount: Int
    public var riskCount: Int
    public var syntaxCount: Int
    /// The run that wrote it.
    public var guideId: String

    public init(path: String, blob: String, language: String? = nil, known: Bool = false, level: GuideLevel = .routine, summary: String,
                blockCount: Int = 0, riskCount: Int = 0, syntaxCount: Int = 0, guideId: String) {
        self.path = path
        self.blob = blob
        self.language = language
        self.known = known
        self.level = level
        self.summary = summary
        self.blockCount = blockCount
        self.riskCount = riskCount
        self.syntaxCount = syntaxCount
        self.guideId = guideId
    }

    private enum CodingKeys: String, CodingKey { case path, blob, language, known, level, summary, blockCount, riskCount, syntaxCount, guideId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let path = lenientValue(String.self, c, .path), !path.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .path, in: c, debugDescription: "a guide without its path")
        }
        func count(_ key: CodingKeys) -> Int { max(0, lenientValue(Int.self, c, key) ?? 0) }
        self.init(path: path, blob: lenientValue(String.self, c, .blob) ?? "",
                  language: lenientValue(String.self, c, .language).flatMap { $0.isEmpty ? nil : $0 },
                  known: lenientValue(Bool.self, c, .known) ?? false, level: GuideLevel(lenient: lenientValue(String.self, c, .level)),
                  summary: lenientValue(String.self, c, .summary) ?? "",
                  blockCount: count(.blockCount), riskCount: count(.riskCount), syntaxCount: count(.syntaxCount),
                  guideId: lenientValue(String.self, c, .guideId) ?? "")
    }
}

/// §79: one file's whole guide (`guide` event, `file_diff.guide`); blocks sorted by `start`.
public struct GuideFile: Sendable, Hashable, Decodable {
    public var head: GuideFileHead
    public var blocks: [GuideBlock]

    public var path: String { head.path }

    public init(head: GuideFileHead, blocks: [GuideBlock] = []) {
        self.head = head
        self.blocks = blocks
    }

    private enum CodingKeys: String, CodingKey { case blocks }

    public init(from decoder: Decoder) throws {
        let head = try GuideFileHead(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(head: head, blocks: lenientElements(GuideBlock.self, c, .blocks).sorted { $0.start < $1.start })
    }
}

/// §79: one run of the guide fork.
public struct GuideRun: Sendable, Hashable, Decodable {
    /// `gd-` + 8 hex digits.
    public var guideId: String
    public var status: GuideRunStatus
    public var trigger: GuideTrigger
    /// The files this run writes, in the prompt's order.
    public var paths: [String]
    /// The B it describes (`gate.reviewEndTree` when it started).
    public var endTree: String
    /// ISO-8601
    public var startedAt: String
    public var endedAt: String?
    /// `failed`: why, in English (`interrupted`, `superseded`, `no_guide`, `side_limit`, the CLI's first line …).
    public var error: String?
    public var costUSD: Double?
    /// Files whose patch was cut at the run's cap.
    public var truncated: [String]

    public var isRunning: Bool { status == .running }

    public init(guideId: String, status: GuideRunStatus = .running, trigger: GuideTrigger = .auto, paths: [String] = [], endTree: String = "",
                startedAt: String = "", endedAt: String? = nil, error: String? = nil, costUSD: Double? = nil, truncated: [String] = []) {
        self.guideId = guideId
        self.status = status
        self.trigger = trigger
        self.paths = paths
        self.endTree = endTree
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.error = error
        self.costUSD = costUSD
        self.truncated = truncated
    }

    private enum CodingKeys: String, CodingKey { case guideId, status, trigger, paths, endTree, startedAt, endedAt, error, costUSD, truncated }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let guideId = lenientValue(String.self, c, .guideId), !guideId.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .guideId, in: c, debugDescription: "a guide run without its id")
        }
        let endedAt = lenientValue(String.self, c, .endedAt)
        // An unknown status reads as running until the run has an end (as `PreReviewRun` does).
        let status = lenientValue(String.self, c, .status).flatMap(GuideRunStatus.init(rawValue:)) ?? (endedAt == nil ? .running : .done)
        self.init(guideId: guideId, status: status,
                  trigger: lenientValue(String.self, c, .trigger).flatMap(GuideTrigger.init(rawValue:)) ?? .auto,
                  paths: lenientElements(String.self, c, .paths), endTree: lenientValue(String.self, c, .endTree) ?? "",
                  startedAt: lenientValue(String.self, c, .startedAt) ?? "", endedAt: endedAt,
                  error: lenientValue(String.self, c, .error), costUSD: lenientValue(Double.self, c, .costUSD),
                  truncated: lenientElements(String.self, c, .truncated))
    }
}

/// §79 `state.gate.guide` (nil: an engine before §79).
public struct GuideState: Sendable, Hashable, Decodable {
    /// The latest run (running, or how the last one ended); nil before the round's first.
    public var run: GuideRun?
    /// Files waiting for a following run.
    public var queued: [String]
    /// Eligible files without a fresh guide, in list order.
    public var missing: [String]
    /// ≤ 3 short lines about the latest turn's change; empty: none.
    public var overview: [String]
    /// The suggested reading order (review paths); empty: none.
    public var order: [String]
    /// Every fresh guide, in `changedFiles` order.
    public var files: [GuideFileHead]
    /// §79.2: a start is decided and its run is not `running` yet (the clients treat it as running).
    public var starting: Bool

    public init(run: GuideRun? = nil, queued: [String] = [], missing: [String] = [], overview: [String] = [], order: [String] = [],
                files: [GuideFileHead] = [], starting: Bool = false) {
        self.run = run
        self.queued = queued
        self.missing = missing
        self.overview = overview
        self.order = order
        self.files = files
        self.starting = starting
    }

    /// The fresh guide of `path` (nil: none).
    public func head(for path: String) -> GuideFileHead? { files.first { $0.path == path } }

    private enum CodingKeys: String, CodingKey { case run, queued, missing, overview, order, files, starting }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(run: lenientValue(GuideRun.self, c, .run), queued: lenientElements(String.self, c, .queued),
                  missing: lenientElements(String.self, c, .missing), overview: lenientElements(String.self, c, .overview).filter { !$0.isEmpty },
                  order: lenientElements(String.self, c, .order), files: lenientElements(GuideFileHead.self, c, .files),
                  starting: lenientValue(Bool.self, c, .starting) ?? false)
    }
}

/// The `guide` event: a run started, wrote a file (`file`) or ended — also the reply to `guide_start`.
public struct GuideReply: Sendable, Equatable {
    public var id: String?
    public var run: GuideRun
    public var file: GuideFile?

    public init(id: String? = nil, run: GuideRun, file: GuideFile? = nil) {
        self.id = id
        self.run = run
        self.file = file
    }
}

extension GuideReply: Decodable {
    private enum CodingKeys: String, CodingKey { case id, run, file }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: lenientValue(String.self, c, .id), run: try c.decode(GuideRun.self, forKey: .run), file: lenientValue(GuideFile.self, c, .file))
    }
}

/// §79.6: the languages of the guide — `id` on the wire (`guideKnownLanguages`, `GuideFileHead.language`), `name` in the
/// settings, `extensions` to name a file's language where the guide has none to say it (a known language's file with "해설
/// 안 함" gets no guide, yet its menu offers "이 언어도 해설해 주세요"). The engine's `GUIDE_LANGUAGES` has the same rows.
public struct GuideLanguage: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var extensions: [String]

    public init(id: String, name: String, extensions: [String] = []) {
        self.id = id
        self.name = name
        self.extensions = extensions
    }

    public static let all: [GuideLanguage] = [
        .init(id: "java", name: "Java", extensions: ["java"]),
        .init(id: "kotlin", name: "Kotlin", extensions: ["kt", "kts"]),
        .init(id: "scala", name: "Scala", extensions: ["scala", "sc"]),
        .init(id: "groovy", name: "Groovy", extensions: ["groovy", "gradle"]),
        .init(id: "swift", name: "Swift", extensions: ["swift"]),
        .init(id: "objc", name: "Objective-C", extensions: ["m", "mm"]),
        .init(id: "c", name: "C", extensions: ["c", "h"]),
        .init(id: "cpp", name: "C++", extensions: ["cpp", "cc", "cxx", "hpp", "hh", "hxx"]),
        .init(id: "csharp", name: "C#", extensions: ["cs"]),
        .init(id: "go", name: "Go", extensions: ["go"]),
        .init(id: "rust", name: "Rust", extensions: ["rs"]),
        .init(id: "python", name: "Python", extensions: ["py", "pyi"]),
        .init(id: "ruby", name: "Ruby", extensions: ["rb"]),
        .init(id: "php", name: "PHP", extensions: ["php"]),
        .init(id: "javascript", name: "JavaScript", extensions: ["js", "jsx", "mjs", "cjs"]),
        .init(id: "typescript", name: "TypeScript", extensions: ["ts", "tsx", "mts", "cts"]),
        .init(id: "dart", name: "Dart", extensions: ["dart"]),
        .init(id: "lua", name: "Lua", extensions: ["lua"]),
        .init(id: "r", name: "R", extensions: ["r"]),
        .init(id: "perl", name: "Perl", extensions: ["pl", "pm"]),
        .init(id: "shell", name: "Shell", extensions: ["sh", "bash", "zsh"]),
        .init(id: "powershell", name: "PowerShell", extensions: ["ps1", "psm1"]),
        .init(id: "sql", name: "SQL", extensions: ["sql"]),
        .init(id: "html", name: "HTML", extensions: ["html", "htm"]),
        .init(id: "css", name: "CSS", extensions: ["css", "scss", "sass", "less"]),
        .init(id: "vue", name: "Vue", extensions: ["vue"]),
        .init(id: "jsp", name: "JSP", extensions: ["jsp", "jspf", "jspx", "tag"]),
        .init(id: "xml", name: "XML", extensions: ["xml"]),
        .init(id: "yaml", name: "YAML", extensions: ["yml", "yaml"]),
        .init(id: "json", name: "JSON", extensions: ["json"]),
        .init(id: "toml", name: "TOML", extensions: ["toml"]),
        .init(id: "properties", name: "Properties", extensions: ["properties"]),
        .init(id: "markdown", name: "Markdown", extensions: ["md", "markdown"]),
    ]

    /// The language `id` names (nil: not in the table — an unknown id is ignored).
    public static func named(_ id: String) -> GuideLanguage? { all.first { $0.id == id } }

    /// `path`'s language by its extension (case-insensitive), as the engine names it; nil: none known.
    public static func of(path: String) -> GuideLanguage? {
        let name = path.split(separator: "/").last.map(String.init) ?? path
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return nil }
        let ext = name[name.index(after: dot)...].lowercased()
        return all.first { $0.extensions.contains(ext) }
    }
}

extension EngineCommand {
    private enum GuideKeys: String, CodingKey { case paths, rewrite, guideId }

    /// The payload of `guide_start` / `guide_cancel` (called from `encode(to:)` after `type`).
    func encodeGuideFields(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: GuideKeys.self)
        switch self {
        case let .guideStart(paths, rewrite):
            try c.encodeIfPresent(paths, forKey: .paths)
            if rewrite { try c.encode(true, forKey: .rewrite) }
        case let .guideCancel(guideId):
            try c.encode(guideId, forKey: .guideId)
        default:
            break
        }
    }
}

/// The §79 / §81.2 fields read off the snapshot.
enum GuideWire {
    private enum GateKeys: String, CodingKey { case guide }
    private enum FileKeys: String, CodingKey { case mechanical }

    /// `gate.guide` (nil: an engine before §79, or not an object).
    static func state(from decoder: Decoder) -> GuideState? {
        guard let c = try? decoder.container(keyedBy: GateKeys.self) else { return nil }
        return lenientValue(GuideState.self, c, .guide)
    }

    /// `changedFiles[].mechanical` (nil: none, an unknown value, or an older engine).
    static func fileMechanical(from decoder: Decoder) -> FileMechanical? {
        guard let c = try? decoder.container(keyedBy: FileKeys.self) else { return nil }
        return lenientValue(String.self, c, .mechanical).flatMap(FileMechanical.init(rawValue:))
    }
}

// MARK: - §80 Ask at the code

extension SideAnchor {
    private enum InlineKeys: String, CodingKey { case inline, blob }

    /// §80: a question asked at a line, hunk or file of the review diff; its thread shows as a card under that place.
    public init(inlineAt path: String, line: Int? = nil, side: DiffSide? = nil, hunkId: Int? = nil, blob: String?) {
        self.init(path: path, hunkId: hunkId, line: line, side: side)
        inline = true
        self.blob = blob
    }

    /// Called at the end of `init(from:)`.
    mutating func decodeInlineFields(from decoder: Decoder) {
        guard let c = try? decoder.container(keyedBy: InlineKeys.self) else { return }
        inline = lenientValue(Bool.self, c, .inline) ?? false
        blob = lenientValue(String.self, c, .blob).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Called at the end of `encode(to:)`.
    func encodeInlineFields(to encoder: Encoder) throws {
        guard inline || blob != nil else { return }
        var c = encoder.container(keyedBy: InlineKeys.self)
        if inline { try c.encode(true, forKey: .inline) }
        try c.encodeIfPresent(blob, forKey: .blob)
    }
}

// MARK: - §81 Review conveniences

/// §81.1: the declaration a hunk changes (`DiffHunk.label`, review diffs).
public struct HunkLabel: Sendable, Hashable, Codable {
    public enum Change: String, Sendable, Hashable { case added, removed }

    /// `cancelOrder`; a constructor: its type's name.
    public var name: String
    /// §62's kinds; an unknown one is kept as sent.
    public var kind: DefinitionKind
    /// The enclosing type as §65 names it (nil: the top level).
    public var container: String?
    /// The declaration's line on its side.
    public var line: Int
    /// Labelled from the old side's symbols — a hunk that only deletes (wire `side: "old"`).
    public var oldSide: Bool
    /// The hunk adds the declaration / removes it.
    public var change: Change?
    /// How many other declarations the hunk's changed lines touch.
    public var more: Int

    public init(name: String, kind: DefinitionKind = .method, container: String? = nil, line: Int, oldSide: Bool = false,
                change: Change? = nil, more: Int = 0) {
        self.name = name
        self.kind = kind
        self.container = container
        self.line = line
        self.oldSide = oldSide
        self.change = change
        self.more = more
    }

    private enum CodingKeys: String, CodingKey { case name, kind, container, line, side, change, more }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let name = lenientValue(String.self, c, .name), !name.isEmpty, let line = lenientValue(Int.self, c, .line) else {
            throw DecodingError.dataCorruptedError(forKey: .name, in: c, debugDescription: "a hunk label without its name or line")
        }
        self.init(name: name, kind: DefinitionKind(rawValue: lenientValue(String.self, c, .kind) ?? ""),
                  container: lenientValue(String.self, c, .container).flatMap { $0.isEmpty ? nil : $0 }, line: line,
                  oldSide: lenientValue(String.self, c, .side) == "old",
                  change: lenientValue(String.self, c, .change).flatMap(Change.init(rawValue:)),
                  more: max(0, lenientValue(Int.self, c, .more) ?? 0))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(name, forKey: .name)
        try c.encode(kind.rawValue, forKey: .kind)
        try c.encodeIfPresent(container, forKey: .container)
        try c.encode(line, forKey: .line)
        if oldSide { try c.encode("old", forKey: .side) }
        try c.encodeIfPresent(change?.rawValue, forKey: .change)
        if more > 0 { try c.encode(more, forKey: .more) }
    }
}

/// §81.2: a hunk whose every change is whitespace, or imports only (`DiffHunk.mechanical`).
public enum HunkMechanical: String, Sendable, Hashable { case `import`, whitespace }

/// §81.2: `changedFiles[].mechanical` — every change of the file is generated, whitespace or imports; it sorts last.
public enum FileMechanical: String, Sendable, Hashable { case `import`, whitespace, generated }
