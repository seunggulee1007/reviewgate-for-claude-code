import Foundation

// MARK: task-rules — docs/PROTOCOL.md §75.1: the user's task rules — a link pattern → how the task is read → the branch and
// folder names → where it starts. Pure rules (no engine): the pattern as a regular expression with its captures, the
// variables a rule needs and which of them are missing, the branch and folder rendered and cleaned, the first rule that
// matches. Stored as `taskRules` (a JSON array, global, ordered: the first match wins); the Windows client keeps the same
// JSON and the same test vectors (`TaskRuleTests` / `taskRules.test.ts`).

/// How a rule's task is read: not at all, by the engine with `gh` (`task_fetch`), or by Claude through an MCP server
/// (`task_read`).
public enum TaskRuleRead: String, Codable, CaseIterable, Sendable {
    case none, github, mcp
}

/// One task rule (§75.1).
public struct TaskRule: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    /// The link pattern; several patterns, one per line.
    public var match: String
    public var read: TaskRuleRead
    /// `read == .mcp`: the MCP server Claude reads the task with.
    public var mcpServer: String?
    /// What a value means, for Claude (`project` → "the task's project code").
    public var fieldHints: [String: String]
    /// The base project (its main worktree); nil / "" = picked in the sheet.
    public var project: String?
    /// The base branch (`develop`); nil / "" = the remote's default branch.
    public var base: String?
    /// The branch template (`feature/{project}/{number}`).
    public var branch: String
    /// The folder template; nil / "" = the workbench location setting (§36.12).
    public var folder: String?
    public var `where`: TaskStartLocation
    /// The first prompt is sent once the chat opens (else it waits as a draft, §63.3).
    public var autoSend: Bool
    /// The first-prompt template; nil = the built-in one.
    public var prompt: String?

    public static let defaultBranch = "feature/{id}"

    public init(id: String = UUID().uuidString, name: String = "", match: String = "", read: TaskRuleRead = .none, mcpServer: String? = nil,
                fieldHints: [String: String] = [:], project: String? = nil, base: String? = nil, branch: String = TaskRule.defaultBranch,
                folder: String? = nil, where location: TaskStartLocation = .workbench, autoSend: Bool = true, prompt: String? = nil) {
        self.id = id
        self.name = name
        self.match = match
        self.read = read
        self.mcpServer = mcpServer
        self.fieldHints = fieldHints
        self.project = project
        self.base = base
        self.branch = branch
        self.folder = folder
        self.where = location
        self.autoSend = autoSend
        self.prompt = prompt
    }

    private enum CodingKeys: String, CodingKey { case id, name, match, read, mcpServer, fieldHints, project, base, branch, folder, `where`, autoSend, prompt }

    /// Field by field: a rule without a pattern or a branch is no rule (dropped by the list); any other bad field takes its
    /// default.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let match = lenientValue(String.self, c, .match), let branch = lenientValue(String.self, c, .branch) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "A task rule needs match and branch"))
        }
        self.init(id: lenientValue(String.self, c, .id).flatMap { $0.isEmpty ? nil : $0 } ?? UUID().uuidString,
                  name: lenientValue(String.self, c, .name) ?? "",
                  match: match,
                  read: lenientValue(TaskRuleRead.self, c, .read) ?? .none,
                  mcpServer: lenientValue(String.self, c, .mcpServer),
                  fieldHints: lenientValue([String: String].self, c, .fieldHints) ?? [:],
                  project: lenientValue(String.self, c, .project),
                  base: lenientValue(String.self, c, .base),
                  branch: branch,
                  folder: lenientValue(String.self, c, .folder),
                  where: lenientValue(TaskStartLocation.self, c, .where) ?? .workbench,
                  autoSend: lenientValue(Bool.self, c, .autoSend) ?? true,
                  prompt: lenientValue(String.self, c, .prompt))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encode(match, forKey: .match)
        try c.encode(read, forKey: .read)
        try c.encodeIfPresent(mcpServer, forKey: .mcpServer)
        if !fieldHints.isEmpty { try c.encode(fieldHints, forKey: .fieldHints) }
        try c.encodeIfPresent(project, forKey: .project)
        try c.encodeIfPresent(base, forKey: .base)
        try c.encode(branch, forKey: .branch)
        try c.encodeIfPresent(folder, forKey: .folder)
        try c.encode(`where`, forKey: .where)
        try c.encode(autoSend, forKey: .autoSend)
        try c.encodeIfPresent(prompt, forKey: .prompt)
    }

    /// The pattern's lines that are not blank.
    public var patterns: [String] {
        match.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    /// The name shown for the rule (its first pattern when it has no name).
    public var displayName: String {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? (patterns.first ?? "") : trimmed
    }

    /// The variables the branch and folder use that no pattern captures — read from the task or asked inline.
    public var missingVariables: [String] {
        TaskRuleVariables.missing(branch: branch, folder: folder ?? "", captures: TaskRulePattern.captureNames(match))
    }
}

// MARK: - Storage

public extension AppSettings.Key {
    /// §75.1: JSON `[TaskRule]` — global, ordered; the first rule that matches wins.
    static let taskRules = "taskRules"
}

public extension AppSettings {
    /// The rules, read element by element (a bad rule is dropped, the others kept).
    static func taskRules(defaults: UserDefaults = .standard) -> [TaskRule] {
        guard let data = defaults.data(forKey: Key.taskRules) ?? defaults.string(forKey: Key.taskRules).map({ Data($0.utf8) }) else { return [] }
        return (try? JSONDecoder().decode(LenientRuleList.self, from: data))?.rules ?? []
    }

    static func setTaskRules(_ rules: [TaskRule], defaults: UserDefaults = .standard) {
        guard let data = try? JSONEncoder().encode(rules) else { return }
        defaults.set(data, forKey: Key.taskRules)
    }
}

/// `[TaskRule]` keeping the rules that decode.
private struct LenientRuleList: Decodable {
    var rules: [TaskRule] = []

    init(from decoder: Decoder) throws {
        var list = try decoder.unkeyedContainer()
        while !list.isAtEnd {
            if let rule = try? list.decode(TaskRule.self) {
                rules.append(rule)
            } else if (try? list.decode(JSONValue.self)) == nil {
                break
            }
        }
    }
}

// MARK: - The pattern

/// Why a pattern line cannot be used (shown inline in the rules editor).
public enum TaskRulePatternProblem: Error, Equatable, Sendable {
    case empty
    case unclosedBrace
    case badName(String)
    case duplicate(String)

    public var message: String {
        switch self {
        case .empty: String(localized: "The pattern is empty", bundle: .module)
        case .unclosedBrace: String(localized: "A { has no closing }", bundle: .module)
        case let .badName(name): String(localized: "{\(name)} — a name may use only letters, digits and _, and not start with a digit", bundle: .module)
        case let .duplicate(name): String(localized: "{\(name)} is used twice in one pattern", bundle: .module)
        }
    }
}

/// §75.1 patterns: `{name}` captures one path part (`[^/?#\s]+`), `{name*}` anything (`/` too), `*` anything without
/// capturing; scheme and host match case-insensitively, the rest exactly; a link's trailing `/`, `?query` and
/// `#fragment` are ignored unless the pattern names them.
public enum TaskRulePattern {
    enum Token: Equatable {
        case literal(Character, caseless: Bool)
        case variable(String, any: Bool)
        case wildcard
    }

    /// What a pattern is matched against: the text trimmed; in a sentence, its first link.
    public static func input(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let tokens = trimmed.split(whereSeparator: \.isWhitespace).map(String.init)
        guard tokens.count > 1, let link = tokens.first(where: isLink) else { return trimmed }
        return trimLinkPunctuation(link)
    }

    static func isLink(_ s: String) -> Bool {
        let lower = s.lowercased()
        return lower.hasPrefix("http://") || lower.hasPrefix("https://")
    }

    /// A link at the end of a sentence loses the punctuation after it (`…/7).` → `…/7`).
    static func trimLinkPunctuation(_ link: String) -> String {
        var out = Substring(link)
        while let last = out.last, ".,;:!)]>\"'".contains(last) { out = out.dropLast() }
        return String(out)
    }

    /// The names a pattern (all its lines) captures, in order, each once.
    public static func captureNames(_ pattern: String) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for line in pattern.components(separatedBy: .newlines) {
            guard let tokens = try? tokenize(line.trimmingCharacters(in: .whitespaces)) else { continue }
            for case let .variable(name, _) in tokens where seen.insert(name).inserted { out.append(name) }
        }
        return out
    }

    /// The first problem of a pattern's lines (nil: every line can be used).
    public static func problem(_ pattern: String) -> TaskRulePatternProblem? {
        let lines = pattern.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard !lines.isEmpty else { return .empty }
        for line in lines {
            do { _ = try regex(line) } catch let problem as TaskRulePatternProblem { return problem } catch { return .empty }
        }
        return nil
    }

    /// The captures of the first pattern line that matches `text` (the input rule applied first); nil when none does.
    public static func match(_ pattern: String, _ text: String) -> [String: String]? {
        let subject = input(text)
        guard !subject.isEmpty else { return nil }
        for line in pattern.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty, let (re, names) = try? regex(trimmed) else { continue }
            let target = isLink(subject) ? strippedLinkTail(subject, for: trimmed) : subject
            let range = NSRange(target.startIndex..., in: target)
            guard let m = re.firstMatch(in: target, range: range) else { continue }
            var out: [String: String] = [:]
            for (k, name) in names.enumerated() {
                let r = m.range(at: k + 1)
                if r.location != NSNotFound, let sr = Range(r, in: target) { out[name] = String(target[sr]) }
            }
            return out
        }
        return nil
    }

    /// A link without what the pattern does not name: the `#fragment`, the `?query`, a trailing `/`.
    static func strippedLinkTail(_ link: String, for pattern: String) -> String {
        var s = link
        if !pattern.contains("#"), let i = s.firstIndex(of: "#") { s = String(s[..<i]) }
        if !pattern.contains("?"), let i = s.firstIndex(of: "?") { s = String(s[..<i]) }
        if !pattern.hasSuffix("/") { while s.hasSuffix("/"), !s.hasSuffix("://") { s.removeLast() } }
        return s
    }

    /// The anchored regular expression of one pattern line and its capture names (group n + 1 is `names[n]`; ICU's named
    /// groups take no `_`, so the groups are numbered).
    static func regex(_ line: String) throws -> (NSRegularExpression, [String]) {
        let tokens = try tokenize(line)
        guard !tokens.isEmpty else { throw TaskRulePatternProblem.empty }
        var out = "^"
        var names: [String] = []
        var caseless = ""
        func flushCaseless() {
            if !caseless.isEmpty { out += "(?i:\(NSRegularExpression.escapedPattern(for: caseless)))" }
            caseless = ""
        }
        for (i, token) in tokens.enumerated() {
            let last = i == tokens.count - 1
            switch token {
            case let .literal(ch, true):
                caseless.append(ch)
            case let .literal(ch, false):
                flushCaseless()
                out += NSRegularExpression.escapedPattern(for: String(ch))
            case let .variable(name, any):
                flushCaseless()
                if names.contains(name) { throw TaskRulePatternProblem.duplicate(name) }
                names.append(name)
                let body = any ? ".+" : "[^/?#\\s]+"
                out += "(\(body)\(last ? "" : "?"))"   // the only capturing groups, in the names' order
            case .wildcard:
                flushCaseless()
                out += ".*?"
            }
        }
        flushCaseless()
        out += "$"
        do {
            return (try NSRegularExpression(pattern: out), names)
        } catch {
            throw TaskRulePatternProblem.badName(names.last ?? "")
        }
    }

    /// The tokens of one line: scheme and host literals are case-insensitive.
    static func tokenize(_ line: String) throws -> [Token] {
        let chars = Array(line)
        // The scheme and host: up to the first `/` after `://` (only when the line starts with a scheme).
        var hostEnd = 0
        if let r = line.range(of: "://"), line[..<r.lowerBound].allSatisfy({ $0.isASCII && $0.isLetter }), !line[..<r.lowerBound].isEmpty {
            let after = line.distance(from: line.startIndex, to: r.upperBound)
            hostEnd = chars[after...].firstIndex(of: "/") ?? chars.count
        }
        var tokens: [Token] = []
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if ch == "{" {
                guard let close = chars[(i + 1)...].firstIndex(of: "}") else { throw TaskRulePatternProblem.unclosedBrace }
                var name = String(chars[(i + 1)..<close])
                let any = name.hasSuffix("*")
                if any { name.removeLast() }
                guard isName(name) else { throw TaskRulePatternProblem.badName(name) }
                tokens.append(.variable(name, any: any))
                i = close + 1
                continue
            }
            if ch == "}" { throw TaskRulePatternProblem.unclosedBrace }
            tokens.append(ch == "*" ? .wildcard : .literal(ch, caseless: i < hostEnd))
            i += 1
        }
        return tokens
    }

    /// A variable name: ASCII letters, digits and `_`, not starting with a digit.
    static func isName(_ name: String) -> Bool {
        guard let first = name.first, first.isASCII, first.isLetter || first == "_" else { return false }
        return name.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
    }

    /// "규칙 만들기…": a pattern guessed from what was pasted — a link's host and path with its numeric parts as `{p1}`,
    /// `{p2}` (query and fragment left out); a key (`ACME-123`) as `{project}-{number}`; anything else as it is.
    public static func guess(from text: String) -> String {
        let subject = input(text)
        if isLink(subject), let url = URLComponents(string: subject), let scheme = url.scheme, let host = url.host {
            var n = 0
            let parts = url.path.split(separator: "/", omittingEmptySubsequences: true).map { part -> String in
                guard part.allSatisfy({ $0.isASCII && $0.isNumber }) else { return String(part) }
                n += 1
                return "{p\(n)}"
            }
            return "\(scheme.lowercased())://\(host.lowercased())" + (parts.isEmpty ? "" : "/" + parts.joined(separator: "/"))
        }
        if subject.wholeMatch(of: /[A-Za-z][A-Za-z0-9]*-\d+/) != nil { return "{project}-{number}" }
        return subject
    }
}

// MARK: - Variables

/// The variables of a rule's templates: the pattern's captures, then the read's fields, then the built-ins.
public enum TaskRuleVariables {
    /// Given by the app itself: `{id}` (§63.3's), `{title}`, `{url}`, `{repo}`, `{repoParent}`, `{branch}` (folder only),
    /// `{summary}` (prompt only).
    public static let builtIns: Set<String> = ["id", "title", "url", "repo", "repoParent", "branch", "summary"]

    /// The `{name}` a template uses, in order, each once.
    public static func names(in template: String) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for m in template.matches(of: /\{([A-Za-z_][A-Za-z0-9_]*)\}/) {
            let name = String(m.1)
            if seen.insert(name).inserted { out.append(name) }
        }
        return out
    }

    /// The variables the branch and folder use that no capture gives and the app does not know by itself.
    public static func missing(branch: String, folder: String, captures: [String]) -> [String] {
        let given = Set(captures).union(builtIns)
        var seen = Set<String>()
        return (names(in: branch) + names(in: folder)).filter { !given.contains($0) && seen.insert($0).inserted }
    }

    /// The names of `wanted` that have no (non-empty) value in `values`.
    public static func unknown(_ wanted: [String], in values: [String: String]) -> [String] {
        wanted.filter { (values[$0] ?? "").trimmingCharacters(in: .whitespaces).isEmpty }
    }
}

/// The values a rule renders its templates with.
public struct TaskRuleValues: Equatable, Sendable {
    /// The pattern's captures.
    public var captures: [String: String]
    /// The read's fields (`task_read`), then what the user typed inline.
    public var fields: [String: String]
    public var id: String
    public var title: String
    public var url: String
    /// The base project's folder (its main worktree); nil while it is not chosen.
    public var repoPath: String?
    public var summary: String

    public init(captures: [String: String] = [:], fields: [String: String] = [:], id: String = "", title: String = "", url: String = "",
                repoPath: String? = nil, summary: String = "") {
        self.captures = captures
        self.fields = fields
        self.id = id
        self.title = title
        self.url = url
        self.repoPath = repoPath
        self.summary = summary
    }

    /// Captures first, then fields, then the built-ins (`branch` and `summary` are the caller's).
    public var all: [String: String] {
        var out: [String: String] = [:]
        if let repoPath {
            let url = URL(fileURLWithPath: repoPath)
            out["repo"] = url.lastPathComponent
            out["repoParent"] = url.deletingLastPathComponent().path
        }
        if !id.isEmpty { out["id"] = id }
        if !title.isEmpty { out["title"] = title }
        if !url.isEmpty { out["url"] = url }
        for (k, v) in fields where !v.isEmpty { out[k] = v }
        for (k, v) in captures where !v.isEmpty { out[k] = v }
        return out
    }
}

// MARK: - Rendering

/// The branch and folder of a rule, its values cleaned (§75.1): whitespace → `-`, only what a branch part may hold
/// (`[A-Za-z0-9._-]`, as `TaskBranchName.cleanPrefix`), never `..`, no part starting with `-` or `.`. A variable with no
/// value stays as `{name}` (the sheet's preview; Start waits for it).
public enum TaskRuleTemplate {
    /// One value as it goes into a branch or a folder: `acme web` → `acme-web`, `../x` → `x`, `a/b` keeps its `/`.
    public static func clean(_ value: String) -> String {
        let dashed = value.split(whereSeparator: \.isWhitespace).joined(separator: "-")
        let parts = dashed.split(separator: "/").map { raw -> String in
            var part = String(raw.filter { $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) })
            while part.contains("..") { part = part.replacingOccurrences(of: "..", with: ".") }
            while let first = part.first, first == "-" || first == "." { part.removeFirst() }
            while part.hasSuffix(".") || part.hasSuffix(".lock") {
                part = part.hasSuffix(".lock") ? String(part.dropLast(5)) : String(part.dropLast())
            }
            return part
        }
        return parts.filter { !$0.isEmpty }.joined(separator: "/")
    }

    /// `template` with each `{name}` replaced: `raw` names verbatim, the others cleaned; unknown ones kept as `{name}`.
    static func fill(_ template: String, values: [String: String], raw: Set<String> = []) -> String {
        var out = ""
        var rest = Substring(template)
        while let m = rest.firstMatch(of: /\{([A-Za-z_][A-Za-z0-9_]*)\}/) {
            out += rest[..<m.range.lowerBound]
            let name = String(m.1)
            if let value = values[name], !value.trimmingCharacters(in: .whitespaces).isEmpty {
                out += raw.contains(name) ? value : clean(value)
            } else {
                out += "{\(name)}"
            }
            rest = rest[m.range.upperBound...]
        }
        return out + rest
    }

    /// The branch: `feature/{project}/{number}` with project `acme web`, number `7` → `feature/acme-web/7`.
    public static func branch(_ template: String, values: [String: String]) -> String {
        let filled = fill(template.trimmingCharacters(in: .whitespaces), values: values)
        return filled.split(separator: "/", omittingEmptySubsequences: true).joined(separator: "/")
    }

    /// The folder: `{repoParent}/{repo}-wt/{branch}` → `/work/acme-wt/feature/acme/7`. `{repo}`, `{repoParent}` and
    /// `{branch}` go in as they are; `~` is the home folder; a relative folder is under the base project's parent.
    public static func folder(_ template: String, values: [String: String], home: String = NSHomeDirectory()) -> String {
        var filled = fill(template.trimmingCharacters(in: .whitespaces), values: values, raw: ["repo", "repoParent", "branch"])
        guard !filled.isEmpty else { return "" }
        if filled == "~" || filled.hasPrefix("~/") { filled = home + filled.dropFirst() }
        if !filled.hasPrefix("/"), let parent = values["repoParent"] { filled = parent + "/" + filled }
        while filled.contains("//") { filled = filled.replacingOccurrences(of: "//", with: "/") }
        if filled.count > 1, filled.hasSuffix("/") { filled.removeLast() }
        return filled
    }

    /// Whether a rendered branch / folder still waits for a value.
    public static func hasUnknown(_ rendered: String) -> Bool {
        rendered.firstMatch(of: /\{[A-Za-z_][A-Za-z0-9_]*\}/) != nil
    }
}

// MARK: - The rule that matches

/// A rule that matched an input, with its captures.
public struct TaskRuleMatch: Equatable, Sendable {
    public var rule: TaskRule
    public var captures: [String: String]

    public init(rule: TaskRule, captures: [String: String]) {
        self.rule = rule
        self.captures = captures
    }
}

public enum TaskRules {
    /// The first rule whose pattern matches `input` (nil: the built-in fallback, today's §63.3 settings).
    public static func pick(_ rules: [TaskRule], input: String) -> TaskRuleMatch? {
        for rule in rules {
            if let captures = TaskRulePattern.match(rule.match, input) { return TaskRuleMatch(rule: rule, captures: captures) }
        }
        return nil
    }
}
