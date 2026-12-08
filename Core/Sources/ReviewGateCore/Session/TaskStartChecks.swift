import Foundation

// MARK: task-start-checks — docs/PROTOCOL.md §82.4.3: what Start would run into is said before Start, quietly, each with its
// fix — never only red text, never a paused step: uncommitted changes (leave them on the current branch, the default, or
// bring them along — remembered per project), a review waiting or Claude working in the base project's window, the branch
// already there (open it, or another name), this task's workbench already there (open it), a taken folder (the first free
// one is used). `task_start_check` (§82.3) is asked by the sheet's own engine; this decides what it means.

// MARK: - Uncommitted changes

public extension BranchChanges {
    /// The choice's words; `current`: the checked-out branch ("main에 두기").
    func label(current: String) -> String {
        switch self {
        case .leave: String(localized: "Leave Them on \(current)", bundle: .module)
        case .bring: String(localized: "Bring Them to the New Branch", bundle: .module)
        }
    }

    func help(current: String) -> String {
        switch self {
        case .leave: String(localized: "Sets them aside on \(current) — back on \(current), Restore puts them back", bundle: .module)
        case .bring: String(localized: "They come along to the new branch — if a file differs there too, nothing changes and you choose again", bundle: .module)
        }
    }
}

public extension AppSettings.Key {
    /// §82.4.3: JSON `[projectKey: "leave" | "bring"]` — the last choice about uncommitted changes at a task start.
    static let projectTaskStartChanges = "projectTaskStartChanges"
}

public extension AppSettings {
    /// §82.4.3: the base project's last choice about uncommitted changes at a task start (default: leave them).
    static func taskStartChanges(root: String?, defaults: UserDefaults = .standard) -> BranchChanges {
        guard let root else { return .leave }
        return projectChoiceTable(Key.projectTaskStartChanges, defaults)[projectChoiceKey(root)].flatMap(BranchChanges.init(rawValue:)) ?? .leave
    }

    static func setTaskStartChanges(_ choice: BranchChanges, root: String?, defaults: UserDefaults = .standard) {
        guard let root else { return }
        setProjectChoice(choice.rawValue, root: root, key: Key.projectTaskStartChanges, defaults)
    }
}

// MARK: - What Start would run into

/// §82.4.3: one thing Start would run into, said before Start with its fix.
public enum TaskStartNotice: Equatable, Sendable, Hashable {
    /// Uncommitted changes in the base project: leave them on `current` (the default) or bring them along — or a new folder.
    case uncommitted(count: Int, current: String)
    /// Files wait for review in the base project's window: 리뷰로 가기 / 새 폴더로 시작. Start waits.
    case reviewPending(Int)
    /// Claude works in the base project's window: 리뷰로 가기 / 새 폴더로 시작. Start waits.
    case working
    /// The branch is there: 그 브랜치 열기 / 다른 이름 쓰기 (`free`). Start waits.
    case branchExists(name: String, free: String)
    /// "그 브랜치 열기" was chosen: Start checks the branch out (`switch_branch`).
    case opensExisting(String)
    /// The branch is only on the remote (`remote`, `origin/<name>`): start from it (the base) / 다른 이름 쓰기. Start waits —
    /// a new branch of that name from another base would part from it.
    case branchOnRemote(name: String, remote: String, free: String)
    /// The base is the remote branch of that name: the branch is made from it and tracks it.
    case startsFromRemote(String)
    /// The branch is the one checked out here: 지금 브랜치 그대로. Start waits.
    case branchIsCurrent(String)
    /// The branch is checked out in another folder: 열기 (that folder) / 다른 이름 쓰기 (`free`). Start waits.
    case branchElsewhere(name: String, path: String, free: String)
    /// This task's workbench is there: 열기. Start waits.
    case workbenchExists(String)
    /// The folder is taken: the first free one is made instead — 바꾸기.
    case freeFolder(taken: String, free: String)
    /// No workbench can be made at the folder and none is free. Start waits.
    case folderUnusable(String)

    /// The notice's line.
    public var text: String {
        switch self {
        case let .uncommitted(count, _): String(localized: "Uncommitted changes (\(count))", bundle: .module)
        case let .reviewPending(count): String(localized: "\(count) changes wait for review in this window", bundle: .module)
        case .working: String(localized: "Claude is working in this window", bundle: .module)
        case .branchExists: String(localized: "That branch already exists", bundle: .module)
        case .opensExisting: String(localized: "Starts on the existing branch", bundle: .module)
        case let .branchOnRemote(_, remote, _):
            Self.otherRemote(remote).map { String(localized: "That branch is only on \($0), not on origin", bundle: .module) }
                ?? String(localized: "That branch is on the remote only", bundle: .module)
        case let .startsFromRemote(remote): String(localized: "Starts from the remote branch \(remote)", bundle: .module)
        case .branchIsCurrent: String(localized: "You're on this branch now", bundle: .module)
        case .branchElsewhere: String(localized: "Open in another folder", bundle: .module)
        case .workbenchExists: String(localized: "This task's workbench already exists", bundle: .module)
        case let .freeFolder(_, free):
            String(localized: "The folder is taken — making \(URL(fileURLWithPath: free).lastPathComponent) instead", bundle: .module)
        case let .folderUnusable(path): String(localized: "Can't make the workbench there: \(path)", bundle: .module)
        }
    }

    /// §82.3 (0.6.1): the remote of a remote-tracking branch (`upstream/x` → `upstream`) when it is not origin — a fork's
    /// upstream: a branch made from it does not track it (ReviewGate pushes to origin). Nil for origin or no remote.
    public static func otherRemote(_ remote: String) -> String? {
        guard let slash = remote.firstIndex(of: "/"), slash != remote.startIndex else { return nil }
        let name = String(remote[..<slash])
        return name == "origin" ? nil : name
    }

    /// Start waits until it is resolved (its text is Start's tooltip).
    public var blocksStart: Bool {
        switch self {
        case .uncommitted, .opensExisting, .startsFromRemote, .freeFolder: false
        case .reviewPending, .working, .branchExists, .branchOnRemote, .branchIsCurrent, .branchElsewhere, .workbenchExists, .folderUnusable: true
        }
    }

    /// The notice is about the folder field (shown under it).
    public var isFolder: Bool {
        switch self {
        case .freeFolder, .folderUnusable: true
        default: false
        }
    }
}

/// §82.4.3: what the sheet shows before Start and whether Start can run.
public struct TaskStartReadiness: Equatable, Sendable {
    public var notices: [TaskStartNotice] = []
    /// The branch name's problem, under its field.
    public var branchProblem: String?
    /// Why Start waits (nil: it can start): the branch name's problem, else the first notice that blocks.
    public var blocker: String?
    /// The folder Start makes the workbench in when it is not the one the field shows (the first free one).
    public var folder: String?

    public init(notices: [TaskStartNotice] = [], branchProblem: String? = nil, blocker: String? = nil, folder: String? = nil) {
        self.notices = notices
        self.branchProblem = branchProblem
        self.blocker = blocker
        self.folder = folder
    }
}

public enum TaskStartChecks {
    /// What Start would run into for `mode` with `branch` (as the field shows it), by the base project's `check` (nil: not
    /// asked yet) and the base project's window's switch guard (`windowBlocker`, nil: no window has it open).
    /// `opensExisting`: "그 브랜치 열기" was chosen. `base`: the base branch the start goes from (a branch only on the remote
    /// is fine when it is that one).
    public static func evaluate(mode: TaskStartMode, branch rawBranch: String, check: TaskStartCheckReply?,
                                windowBlocker: BranchSwitchBlocker?, opensExisting: Bool, base: String? = nil) -> TaskStartReadiness {
        var out = TaskStartReadiness()
        if let why = mode.unavailable(git: check?.git) {
            out.blocker = why
            return out
        }
        guard mode != .current else { return out }
        let branch = TaskBranchName.clean(rawBranch)
        // A name still waiting for a value (`{name}`) is asked once the task is read: nothing to check yet.
        let known = !TaskRuleTemplate.hasUnknown(branch)
        if known, let problem = TaskBranchName.problem(branch) {
            out.branchProblem = problem.localizedDescription
        }
        if let check, check.git {
            let found = known && out.branchProblem == nil ? check.branch.flatMap { $0.name == branch && $0.valid ? $0 : nil } : nil
            let free = TaskBranchName.free(branch, taken: check.branches)
            switch mode {
            case .branch:
                switch windowBlocker {
                case let .pendingReview(count)?: out.notices.append(.reviewPending(count))
                case .running?: out.notices.append(.working)
                case .dirtyWorktree?, nil: break
                }
                var onCurrent = false
                if let found {
                    if found.name == check.current {
                        onCurrent = true
                        out.notices.append(.branchIsCurrent(found.name))
                    } else if let path = found.worktree {
                        out.notices.append(.branchElsewhere(name: found.name, path: path, free: free))
                    } else if found.exists {
                        out.notices.append(opensExisting ? .opensExisting(found.name) : .branchExists(name: found.name, free: free))
                    } else if let notice = remoteNotice(found, base: base, check: check) {
                        out.notices.append(notice)
                    }
                }
                if check.uncommitted > 0, !onCurrent {
                    out.notices.insert(.uncommitted(count: check.uncommitted, current: check.current ?? "HEAD"), at: 0)
                }
            case .workbench:
                // Checked out right here: this window's branch, no workbench's — git checks a branch out in one folder only.
                if let found, let path = found.worktree {
                    out.notices.append(samePath(path, check.path) ? .branchIsCurrent(found.name) : .workbenchExists(path))
                } else if let found, !found.exists, let notice = remoteNotice(found, base: base, check: check) {
                    out.notices.append(notice)
                }
                if let folder = check.folder {
                    switch folder.state {
                    case .free, .empty:
                        break
                    case .worktree where folder.branch != nil && folder.branch == found?.name:
                        if !out.notices.contains(.workbenchExists(folder.path)) { out.notices.append(.workbenchExists(folder.path)) }
                    case .worktree, .taken, .file:
                        if let free = folder.free {
                            out.notices.append(.freeFolder(taken: folder.path, free: free))
                            out.folder = free
                        } else {
                            out.notices.append(.folderUnusable(folder.path))
                        }
                    case .unwritable:
                        out.notices.append(.folderUnusable(folder.path))
                    }
                }
            case .current:
                break
            }
        }
        out.blocker = out.branchProblem ?? out.notices.first(where: \.blocksStart)?.text
        return out
    }

    /// A branch only on the remote: fine from that remote branch (it is made from it and tracks it), else Start waits.
    /// Another name is one neither a local branch, this remote one nor another listed remote branch has (`<remote>/<name>`).
    private static func remoteNotice(_ found: TaskStartCheckReply.Branch, base: String?, check: TaskStartCheckReply) -> TaskStartNotice? {
        guard !found.exists, let remote = found.remote, !remote.isEmpty else { return nil }
        let free = TaskBranchName.free(found.name, taken: check.branches + [found.name] + TaskBranchName.remoteNames(check.remotes))
        return base == remote ? .startsFromRemote(remote) : .branchOnRemote(name: found.name, remote: remote, free: free)
    }

    /// §82.3 (0.6.1): the start goes from the task branch's own copy on the remote (`branch.remote`) — known only as of the
    /// last fetch, so it is fetched first (with `requireFetch`) even when the remote list did not show it.
    public static func startsFromRemoteCopy(from: String?, branch: String, check: TaskStartCheckReply?) -> Bool {
        guard let from, let found = check?.branch, found.name == branch, let remote = found.remote, !remote.isEmpty else { return false }
        return from == remote
    }

    /// Two paths name one folder (a trailing `/` aside).
    static func samePath(_ a: String, _ b: String) -> Bool {
        URL(fileURLWithPath: a).standardizedFileURL.path == URL(fileURLWithPath: b).standardizedFileURL.path
    }
}

// MARK: - Asking

/// How `task_start_check` ended.
public enum TaskStartCheckOutcome: Equatable, Sendable {
    case checked(TaskStartCheckReply)
    /// The engine cannot check (before §82.3), or the check failed: the sheet goes on without notices.
    case unavailable(String)
}

extension AppState {
    /// §82.3: what a task start in the base project at `path` would run into — read-only, answered by this window's engine
    /// with or without a project of its own. `folder`: only the one the rule or the user gives (else the engine's default
    /// for the branch); `location`: the base project's workbench location setting.
    public func taskStartCheck(path: String, branch: String?, folder: String?, location: WorkbenchLocation?,
                               taskId: String?) async -> TaskStartCheckOutcome {
        do {
            let reply = try await typedReply(.taskStartCheck(path: path, branch: branch, folder: folder, location: location, taskId: taskId))
            guard case let .taskStartCheck(check) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
            return .checked(check)
        } catch let error as EngineClientError {
            return .unavailable(error.userMessage)
        } catch {
            return .unavailable(error.localizedDescription)
        }
    }
}
