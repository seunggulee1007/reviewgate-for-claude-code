import Foundation

// MARK: task-changes — docs/PROTOCOL.md §82: the wire of a task start's uncommitted changes and pre-checks.
// `create_branch {changes, requireFetch}` / `switch_branch {changes}` leave the changes in a stash on the current branch or
// bring them along; `state.branches.uncommitted` says whether there are any, `state.branches.leftChanges` what a task start
// left on the checked-out branch, and `restore_left_changes` puts one back. `task_start_check` (§82.3) is what Start would
// run into, asked before Start.

/// §82: what `create_branch` / `switch_branch` do with uncommitted changes.
public enum BranchChanges: String, Codable, Sendable, Equatable, CaseIterable {
    /// Stashed on the current branch first ("ReviewGate: left on <branch>"); they come back there with 되돌리기.
    case leave
    /// Carried to the new branch by git when it can (`changes_conflict` names the files when it cannot).
    case bring
}

/// §82: one ReviewGate stash left on the checked-out branch, newest first in `BranchesInfo.leftChanges` — then (0.6.1) the
/// ones left on a branch that is gone (`orphaned`).
public struct LeftChanges: Codable, Sendable, Equatable, Identifiable {
    /// The stash commit — what `restore_left_changes` / `drop_left_changes` take.
    public var stash: String
    /// The branch (or short commit) the changes were left on.
    public var branch: String
    /// When (ISO-8601); nil when unknown.
    public var at: String?
    /// Its files, changed and untracked (at most 50, sorted).
    public var paths: [String]
    /// 0.6.1: how many files it holds — all of them; nil when the engine could not read them (or is older).
    public var fileCount: Int?
    /// 0.6.1: no local branch has `branch` any more (renamed or deleted) — 되돌리기 onto this branch, or 버리기.
    public var orphaned: Bool
    /// 0.6.1 (with `orphaned`): left on a detached HEAD — `branch` is that commit's short id; no branch is gone.
    public var detached: Bool

    public var id: String { stash }

    public init(stash: String, branch: String, at: String? = nil, paths: [String] = [], fileCount: Int? = nil, orphaned: Bool = false,
                detached: Bool = false) {
        self.stash = stash
        self.branch = branch
        self.at = at
        self.paths = paths
        self.fileCount = fileCount
        self.orphaned = orphaned
        self.detached = detached
    }

    private enum CodingKeys: String, CodingKey { case stash, branch, at, paths, fileCount, orphaned, detached }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stash = try c.decode(String.self, forKey: .stash)
        branch = lenientValue(String.self, c, .branch) ?? ""
        at = lenientValue(String.self, c, .at)
        paths = lenientElements(String.self, c, .paths)
        fileCount = lenientValue(Int.self, c, .fileCount)
        orphaned = lenientValue(Bool.self, c, .orphaned) ?? false
        detached = lenientValue(Bool.self, c, .detached) ?? false
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(stash, forKey: .stash)
        try c.encode(branch, forKey: .branch)
        try c.encodeIfPresent(at, forKey: .at)
        try c.encode(paths, forKey: .paths)
        try c.encodeIfPresent(fileCount, forKey: .fileCount)
        if orphaned { try c.encode(true, forKey: .orphaned) }
        if detached { try c.encode(true, forKey: .detached) }
    }

    /// §82.4.6: the entry the notice shows — the newest left on this branch, else (0.6.1) the newest whose branch is gone.
    public static func shown(_ list: [LeftChanges]?) -> LeftChanges? {
        list?.first { !$0.orphaned } ?? list?.first
    }

    /// `at` as a date (nil when unknown or unreadable).
    public var date: Date? {
        guard let at else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: at) ?? ISO8601DateFormatter().date(from: at)
    }
}

/// §82.3: what is at a workbench folder.
public enum TaskStartFolderState: String, Codable, Sendable, Equatable {
    /// Nothing, and the folder above takes a new one.
    case free
    /// An empty folder (taken as it is).
    case empty
    /// A worktree of the base project's repository.
    case worktree
    /// A folder with something in it.
    case taken
    case file
    /// Nothing, but the folder above takes no new one.
    case unwritable
}

/// §82.3 reply to `task_start_check`.
public struct TaskStartCheckReply: Sendable, Equatable, Decodable {
    /// The task's branch: git takes the name, a local branch has it, the worktree that has it checked out; `remote` (0.6.1):
    /// without a local branch, the remote-tracking branch of that name (`origin/<name>`) — nil from an older engine.
    public struct Branch: Sendable, Equatable, Decodable {
        public var name: String
        public var valid: Bool
        public var exists: Bool
        public var worktree: String?
        public var remote: String?

        public init(name: String, valid: Bool = true, exists: Bool = false, worktree: String? = nil, remote: String? = nil) {
            self.name = name
            self.valid = valid
            self.exists = exists
            self.worktree = worktree
            self.remote = remote
        }

        private enum CodingKeys: String, CodingKey { case name, valid, exists, worktree, remote }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(name: lenientValue(String.self, c, .name) ?? "", valid: lenientValue(Bool.self, c, .valid) ?? true,
                      exists: lenientValue(Bool.self, c, .exists) ?? false, worktree: lenientValue(String.self, c, .worktree),
                      remote: lenientValue(String.self, c, .remote))
        }
    }

    /// The workbench folder: its state, the branch a worktree there has, the first free folder when it is taken.
    public struct Folder: Sendable, Equatable, Decodable {
        public var path: String
        public var state: TaskStartFolderState
        public var branch: String?
        public var free: String?

        public init(path: String, state: TaskStartFolderState, branch: String? = nil, free: String? = nil) {
            self.path = path
            self.state = state
            self.branch = branch
            self.free = free
        }

        private enum CodingKeys: String, CodingKey { case path, state, branch, free }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.init(path: lenientValue(String.self, c, .path) ?? "",
                      state: lenientValue(TaskStartFolderState.self, c, .state) ?? .taken,
                      branch: lenientValue(String.self, c, .branch), free: lenientValue(String.self, c, .free))
        }
    }

    public var id: String?
    /// The repository's top level (git's), else the path as asked.
    public var path: String
    /// false: not a git repository — a task starts there as it is.
    public var git: Bool
    /// The checked-out branch; nil: detached.
    public var current: String?
    /// What `create_branch {changes: "leave"}` would stash.
    public var uncommitted: Int
    /// Local branches, the current first, then newest.
    public var branches: [String]
    /// Remote-tracking branches (`origin/develop`), newest first.
    public var remotes: [String]
    public var remoteDefault: String?
    public var branch: Branch?
    public var folder: Folder?

    public init(id: String? = nil, path: String, git: Bool = true, current: String? = nil, uncommitted: Int = 0, branches: [String] = [],
                remotes: [String] = [], remoteDefault: String? = nil, branch: Branch? = nil, folder: Folder? = nil) {
        self.id = id
        self.path = path
        self.git = git
        self.current = current
        self.uncommitted = uncommitted
        self.branches = branches
        self.remotes = remotes
        self.remoteDefault = remoteDefault
        self.branch = branch
        self.folder = folder
    }

    private enum CodingKeys: String, CodingKey { case id, path, git, current, uncommitted, branches, remotes, remoteDefault, branch, folder }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: lenientValue(String.self, c, .id), path: lenientValue(String.self, c, .path) ?? "",
                  git: lenientValue(Bool.self, c, .git) ?? false, current: lenientValue(String.self, c, .current),
                  uncommitted: max(0, lenientValue(Int.self, c, .uncommitted) ?? 0),
                  branches: lenientElements(String.self, c, .branches), remotes: lenientElements(String.self, c, .remotes),
                  remoteDefault: lenientValue(String.self, c, .remoteDefault),
                  branch: lenientValue(Branch.self, c, .branch), folder: lenientValue(Folder.self, c, .folder))
    }
}

extension EngineCommand {
    private enum TaskChangesKeys: String, CodingKey { case changes, requireFetch, stash, path, branch, folder, location, taskId }

    /// `create_branch {changes?, requireFetch?}`, `switch_branch {changes?}`, `restore_left_changes {stash}`, `drop_left_changes {stash}`,
    /// `task_start_check {path, branch?, folder?, location?, taskId?}`.
    func encodeTaskChangesFields(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: TaskChangesKeys.self)
        switch self {
        case let .createBranch(_, _, _, changes, requireFetch):
            try c.encodeIfPresent(changes?.rawValue, forKey: .changes)
            try c.encodeIfPresent(requireFetch, forKey: .requireFetch)
        case let .switchBranch(_, changes):
            try c.encodeIfPresent(changes?.rawValue, forKey: .changes)
        case let .restoreLeftChanges(stash), let .dropLeftChanges(stash):
            try c.encode(stash, forKey: .stash)
        case let .taskStartCheck(path, branch, folder, location, taskId):
            try c.encode(path, forKey: .path)
            try c.encodeIfPresent(branch, forKey: .branch)
            try c.encodeIfPresent(folder, forKey: .folder)
            try c.encodeIfPresent(location, forKey: .location)
            try c.encodeIfPresent(taskId, forKey: .taskId)
        default: break
        }
    }
}

public extension BranchesInfo {
    /// §82: there are uncommitted changes a task start must decide about — the engine's count, else (an engine before §82)
    /// its switch guard saying the tree is dirty.
    var hasUncommittedChanges: Bool {
        if let uncommitted { return uncommitted > 0 }
        return switchBlocker == .dirtyWorktree
    }
}
