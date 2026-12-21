// MARK: diagnostics — docs/PROTOCOL.md §85: compile and lint errors on the wire — the language server's `diagnostics` of the
// edited JS / TS / Vue file, the Java / Kotlin compile check (`build_check`) and `state.buildCheck`. Read leniently: an odd
// value never fails the whole event, and an older engine sends none of it.
import Foundation

/// §85: how bad a problem is. `info` is tsserver's suggestion (an unused name), never counted.
public enum DiagnosticSeverity: String, Sendable, Hashable, Codable, Comparable {
    case error, warning, info

    private var rank: Int { self == .error ? 0 : self == .warning ? 1 : 2 }
    /// The worse first.
    public static func < (a: Self, b: Self) -> Bool { a.rank < b.rank }
}

/// §85: one problem in a file. Lines and columns are 1-based, columns in UTF-16 code units; the end is exclusive. javac
/// knows only the start: `endLine == line`, `endColumn == column` (an empty range).
public struct Diagnostic: Sendable, Hashable, Codable {
    public var line: Int
    public var column: Int
    public var endLine: Int
    public var endColumn: Int
    public var severity: DiagnosticSeverity
    public var message: String
    /// tsserver's number as text (`"2322"`); absent for javac / kotlinc.
    public var code: String?
    /// `ts`, `javac`, `kotlinc` (kept as sent).
    public var source: String

    public init(line: Int, column: Int, endLine: Int? = nil, endColumn: Int? = nil, severity: DiagnosticSeverity = .error,
                message: String, code: String? = nil, source: String = "ts") {
        self.line = line
        self.column = column
        self.endLine = endLine ?? line
        self.endColumn = endColumn ?? column
        self.severity = severity
        self.message = message
        self.code = code
        self.source = source
    }

    /// javac's: nothing but the start.
    public var isEmptyRange: Bool { endLine < line || (endLine == line && endColumn <= column) }

    /// Who found it, as the hover says: `ts(2322)`, `javac`, `kotlinc`.
    public var origin: String { code.map { "\(source)(\($0))" } ?? source }

    private enum CodingKeys: String, CodingKey { case line, column, endLine, endColumn, severity, message, code, source }

    /// Without a line or a message it is no problem to show; an unknown severity reads as a warning.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let line = lenientValue(Int.self, c, .line), let message = lenientValue(String.self, c, .message) else {
            throw DecodingError.dataCorruptedError(forKey: .line, in: c, debugDescription: "no line or message")
        }
        let column = max(1, lenientValue(Int.self, c, .column) ?? 1)
        self.init(line: max(1, line), column: column, endLine: lenientValue(Int.self, c, .endLine), endColumn: lenientValue(Int.self, c, .endColumn),
                  severity: lenientValue(String.self, c, .severity).map { DiagnosticSeverity(rawValue: $0) ?? .warning } ?? .error,
                  message: message, code: lenientValue(String.self, c, .code), source: lenientValue(String.self, c, .source) ?? "ts")
    }
}

/// §85.1: why the language server gave no marks, or `ok`.
public enum DiagnosticsStatus: String, Sendable, Hashable, Codable {
    case ok, starting, timeout, failed, unavailable
}

/// §85.1: the language server's problems in one file for the text of `version` (emitted without an id, to every client).
public struct DiagnosticsEvent: Sendable, Equatable, Codable {
    /// As the `file_diagnostics` command sent it.
    public var path: String
    public var version: String
    public var status: DiagnosticsStatus
    /// Errors first, then warnings, then hints; ≤ 200. Empty unless `ok`.
    public var diagnostics: [Diagnostic]
    public var truncated: Bool
    /// `failed`: why (English).
    public var error: String?

    public init(path: String, version: String, status: DiagnosticsStatus = .ok, diagnostics: [Diagnostic] = [], truncated: Bool = false, error: String? = nil) {
        self.path = path
        self.version = version
        self.status = status
        self.diagnostics = diagnostics
        self.truncated = truncated
        self.error = error
    }

    private enum CodingKeys: String, CodingKey { case path, version, status, diagnostics, truncated, error }

    /// Without a path or a version nobody can apply it; an unknown status reads as `failed`.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let path = lenientValue(String.self, c, .path), let version = lenientValue(String.self, c, .version) else {
            throw DecodingError.dataCorruptedError(forKey: .path, in: c, debugDescription: "no path or version")
        }
        self.init(path: path, version: version,
                  status: lenientValue(String.self, c, .status).map { DiagnosticsStatus(rawValue: $0) ?? .failed } ?? .failed,
                  diagnostics: lenientElements(Diagnostic.self, c, .diagnostics), truncated: lenientValue(Bool.self, c, .truncated) ?? false,
                  error: lenientValue(String.self, c, .error))
    }
}

/// §85.3: one compile check's state.
public enum BuildCheckRunState: String, Sendable, Hashable, Codable {
    case running, ok, failed, timeout, cancelled
}

/// §85.4: one file's problems from the build (repo-relative path), errors first then line order.
public struct BuildCheckFile: Sendable, Hashable, Codable {
    public var path: String
    public var diagnostics: [Diagnostic]

    public init(path: String, diagnostics: [Diagnostic]) {
        self.path = path
        self.diagnostics = diagnostics
    }

    private enum CodingKeys: String, CodingKey { case path, diagnostics }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(path: try c.decode(String.self, forKey: .path), diagnostics: lenientElements(Diagnostic.self, c, .diagnostics))
    }
}

/// §85.3: one compile check — the reply to `build_check` (`running`) and emitted (no id) when it ends. A client shows the
/// latest `runId` only.
public struct BuildCheckEvent: Sendable, Equatable, Codable {
    public var id: String?
    public var runId: Int
    /// `gradle` or `maven` (kept as sent).
    public var tool: String
    /// What runs, as a user would type it.
    public var command: String
    public var state: BuildCheckRunState
    /// ISO-8601.
    public var startedAt: String
    public var finishedAt: String?
    /// The build's exit status once it ended by itself.
    public var exitCode: Int?
    public var files: [BuildCheckFile]
    /// Counted before the caps.
    public var errors: Int
    public var warnings: Int
    public var truncated: Bool
    /// `failed` with no problem read, `timeout`: the output's last lines.
    public var tail: String?

    public init(id: String? = nil, runId: Int, tool: String = "gradle", command: String = "", state: BuildCheckRunState, startedAt: String = "",
                finishedAt: String? = nil, exitCode: Int? = nil, files: [BuildCheckFile] = [], errors: Int = 0, warnings: Int = 0,
                truncated: Bool = false, tail: String? = nil) {
        self.id = id
        self.runId = runId
        self.tool = tool
        self.command = command
        self.state = state
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.exitCode = exitCode
        self.files = files
        self.errors = errors
        self.warnings = warnings
        self.truncated = truncated
        self.tail = tail
    }

    private enum CodingKeys: String, CodingKey {
        case id, runId, tool, command, state, startedAt, finishedAt, exitCode, files, errors, warnings, truncated, tail
    }

    /// Without a run id or a state it cannot be told from another run; an unknown state reads as `failed`.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let runId = lenientValue(Int.self, c, .runId), let state = lenientValue(String.self, c, .state) else {
            throw DecodingError.dataCorruptedError(forKey: .runId, in: c, debugDescription: "no runId or state")
        }
        let files = lenientElements(BuildCheckFile.self, c, .files)
        let counted = files.flatMap(\.diagnostics)
        self.init(id: lenientValue(String.self, c, .id), runId: runId, tool: lenientValue(String.self, c, .tool) ?? "",
                  command: lenientValue(String.self, c, .command) ?? "", state: BuildCheckRunState(rawValue: state) ?? .failed,
                  startedAt: lenientValue(String.self, c, .startedAt) ?? "", finishedAt: lenientValue(String.self, c, .finishedAt),
                  exitCode: lenientValue(Int.self, c, .exitCode), files: files,
                  errors: lenientValue(Int.self, c, .errors) ?? counted.filter { $0.severity == .error }.count,
                  warnings: lenientValue(Int.self, c, .warnings) ?? counted.filter { $0.severity == .warning }.count,
                  truncated: lenientValue(Bool.self, c, .truncated) ?? false, tail: lenientValue(String.self, c, .tail))
    }
}

/// §85.3 `state.buildCheck`: present while the open project has a Gradle or Maven build at its root.
public struct BuildCheckState: Sendable, Equatable, Codable {
    /// `gradle` or `maven` (kept as sent).
    public var tool: String
    public var command: String
    /// The user allowed this project's build to run; false: `build_check` is refused `build_check_needs_consent`.
    public var allowed: Bool
    public var running: Bool
    /// Why it cannot run here (English); nil: it can.
    public var unavailable: String?

    public init(tool: String = "gradle", command: String, allowed: Bool = false, running: Bool = false, unavailable: String? = nil) {
        self.tool = tool
        self.command = command
        self.allowed = allowed
        self.running = running
        self.unavailable = unavailable
    }

    private enum CodingKeys: String, CodingKey { case tool, command, allowed, running, unavailable }

    /// Never throws: an odd field falls back, so the snapshot around it still decodes.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(tool: lenientValue(String.self, c, .tool) ?? "", command: lenientValue(String.self, c, .command) ?? "",
                  allowed: lenientValue(Bool.self, c, .allowed) ?? false, running: lenientValue(Bool.self, c, .running) ?? false,
                  unavailable: lenientValue(String.self, c, .unavailable).flatMap { $0.isEmpty ? nil : $0 })
    }
}
