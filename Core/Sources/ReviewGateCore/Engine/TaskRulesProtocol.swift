import Foundation

// MARK: task-rules — docs/PROTOCOL.md §75.2 / §75.3: the wire of the one-step task start and of finished workbenches.
// `task_read` (Claude reads a task through an MCP server), `create_branch {fetch}`, `workbench_create`'s already-started
// replies, `workbench_done_scan` → `workbench_done`, `workbench_remove {deleteBranch}`. Decoded leniently: an engine before
// §75 answers `unknown_command` and the clients go on without the read (inline fields) or the scan (no notice).

/// One value `task_read` asks Claude for, with what it means.
public struct TaskReadField: Codable, Sendable, Hashable {
    public var name: String
    public var hint: String?

    public init(name: String, hint: String? = nil) {
        self.name = name
        self.hint = hint
    }
}

/// §75.2 reply to `task_read`: the task's title, the fields asked for and a summary of what to do.
public struct TaskReadReply: Sendable, Equatable, Decodable {
    public var id: String?
    public var title: String
    public var fields: [String: String]
    public var summary: String

    public init(id: String? = nil, title: String = "", fields: [String: String] = [:], summary: String = "") {
        self.id = id
        self.title = title
        self.fields = fields
        self.summary = summary
    }

    private enum CodingKeys: String, CodingKey { case id, title, fields, summary }

    /// Strings only: a field that is not a string is left out.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = lenientValue(String.self, c, .id)
        title = lenientValue(String.self, c, .title) ?? ""
        summary = lenientValue(String.self, c, .summary) ?? ""
        var out: [String: String] = [:]
        if let raw = lenientValue([String: JSONValue].self, c, .fields) {
            for (key, value) in raw { if case let .string(s) = value { out[key] = s } }
        }
        fields = out
    }
}

/// §75.3: why a workbench is finished.
public enum WorkbenchDoneReason: String, Sendable, Equatable {
    /// Its PR was merged.
    case prMerged = "pr_merged"
    /// Its branch is in the base branch.
    case merged
    /// Its upstream branch was deleted on the remote.
    case gone
}

/// §75.3 one finished workbench.
public struct WorkbenchDone: Sendable, Equatable, Identifiable, Decodable {
    public var path: String
    public var branch: String
    public var reason: WorkbenchDoneReason
    public var pr: Int?
    /// Uncommitted changes in it.
    public var dirty: Bool
    /// Commits on no remote branch.
    public var unpushed: Int
    /// A live ReviewGate session holds it.
    public var locked: Bool
    /// Its HEAD commit at the scan; `workbench_remove {head}` (nil: an engine before it).
    public var head: String?

    public var id: String { path }

    public init(path: String, branch: String, reason: WorkbenchDoneReason, pr: Int? = nil, dirty: Bool = false, unpushed: Int = 0, locked: Bool = false, head: String? = nil) {
        self.path = path
        self.branch = branch
        self.reason = reason
        self.pr = pr
        self.dirty = dirty
        self.unpushed = unpushed
        self.locked = locked
        self.head = head
    }

    private enum CodingKeys: String, CodingKey { case path, branch, reason, pr, dirty, unpushed, locked, head }

    /// An item without a path or with a reason this app does not know is no item (dropped by the list).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let path = lenientValue(String.self, c, .path), !path.isEmpty,
              let reason = lenientValue(String.self, c, .reason).flatMap(WorkbenchDoneReason.init(rawValue:)) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "A done workbench needs a path and a known reason"))
        }
        self.init(path: path, branch: lenientValue(String.self, c, .branch) ?? "", reason: reason, pr: lenientValue(Int.self, c, .pr),
                  dirty: lenientValue(Bool.self, c, .dirty) ?? false, unpushed: max(0, lenientValue(Int.self, c, .unpushed) ?? 0),
                  locked: lenientValue(Bool.self, c, .locked) ?? false, head: lenientValue(String.self, c, .head).flatMap { $0.isEmpty ? nil : $0 })
    }
}

/// §75.3 reply to `workbench_done_scan`.
public struct WorkbenchDoneReply: Sendable, Equatable, Decodable {
    public var id: String?
    public var items: [WorkbenchDone]

    public init(id: String? = nil, items: [WorkbenchDone] = []) {
        self.id = id
        self.items = items
    }

    private enum CodingKeys: String, CodingKey { case id, items }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = lenientValue(String.self, c, .id)
        items = lenientElements(WorkbenchDone.self, c, .items)
    }
}

/// §75.3 what a `result` may carry besides `ok`: `existingBranch` (a `workbench_create` that checked out a branch that was
/// there), `branchKept` (a `workbench_remove` whose branch could not be deleted), `path` (the worktree a `branch_in_use`
/// refusal names). Read at the top level and in a `data` object alike. §82: `changes` (`left` / `brought`) and `stash` of
/// a `create_branch {changes}`. §83: `version` and `reason` of a refused `save_file`.
public struct ResultExtras: Sendable, Equatable, Decodable {
    public var existingBranch: Bool?
    public var branchKept: String?
    public var path: String?
    public var changes: String?
    public var stash: String?
    public var version: String?
    public var reason: String?

    public init(existingBranch: Bool? = nil, branchKept: String? = nil, path: String? = nil, changes: String? = nil, stash: String? = nil,
                version: String? = nil, reason: String? = nil) {
        self.existingBranch = existingBranch
        self.branchKept = branchKept
        self.path = path
        self.changes = changes
        self.stash = stash
        self.version = version
        self.reason = reason
    }

    private enum CodingKeys: String, CodingKey { case existingBranch, branchKept, path, changes, stash, version, reason, data }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let data = try? c.nestedContainer(keyedBy: CodingKeys.self, forKey: .data)
        existingBranch = lenientValue(Bool.self, c, .existingBranch) ?? data.flatMap { lenientValue(Bool.self, $0, .existingBranch) }
        branchKept = lenientValue(String.self, c, .branchKept) ?? data.flatMap { lenientValue(String.self, $0, .branchKept) }
        path = lenientValue(String.self, c, .path) ?? data.flatMap { lenientValue(String.self, $0, .path) }
        changes = lenientValue(String.self, c, .changes) ?? data.flatMap { lenientValue(String.self, $0, .changes) }
        stash = lenientValue(String.self, c, .stash) ?? data.flatMap { lenientValue(String.self, $0, .stash) }
        version = lenientValue(String.self, c, .version)
        reason = lenientValue(String.self, c, .reason)
    }

    /// nil when it carries nothing.
    var orNil: ResultExtras? { self == ResultExtras() ? nil : self }
}

extension EngineCommand {
    private enum TaskRuleKeys: String, CodingKey { case ref, server, fields, fetch }

    /// `task_read {ref, server, fields}`, `workbench_done_scan {fetch?}`.
    func encodeTaskRuleFields(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: TaskRuleKeys.self)
        switch self {
        case let .taskRead(ref, server, fields):
            try c.encode(ref, forKey: .ref)
            try c.encode(server, forKey: .server)
            try c.encode(fields, forKey: .fields)
        case let .workbenchDoneScan(fetch):
            try c.encodeIfPresent(fetch, forKey: .fetch)
        default: break
        }
    }
}
