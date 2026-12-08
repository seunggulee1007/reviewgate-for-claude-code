import Foundation

// MARK: task-rules — docs/PROTOCOL.md §75.4: the one-step "업무로 시작" sheet. What a pasted task becomes (the rule that
// matches, or today's §63.3 settings), the steps it runs — (the clone of the task's repository) → read → the latest code →
// the workbench (or branch) → the setup command → open — with a check each, where it pauses (a missing value, a read that failed, a workbench that is already
// there) and the first prompt, sent once the new chat is ready when the rule says so. The App's sheet only shows this.

// MARK: - The plan

/// How the task is read before anything is made.
public enum TaskStartRead: Equatable, Sendable {
    case none
    /// The engine reads a GitHub issue (`task_fetch`).
    case github(ref: String)
    /// Claude reads it through an MCP server (`task_read`), asked for these values besides its title and summary.
    case mcp(server: String, fields: [TaskReadField])
}

/// What one pasted task starts as: the rule that matched (nil: the built-in fallback, today's §63.3 settings).
public struct TaskStartPlan: Equatable, Sendable {
    /// What the patterns were matched against (`TaskRulePattern.input`).
    public var input: String
    public var reference: TaskReference?
    public var match: TaskRuleMatch?
    /// The base project's Tasks settings (the fallback's branch prefix, location, platform, template).
    public var settings: TaskStartSettings
    public var location: TaskStartLocation
    public var read: TaskStartRead
    /// The base branch (`develop`); nil = the remote's default branch.
    public var base: String?
    public var autoSend: Bool
    /// §82.4.2: the branch the user typed in the sheet (nil: the rule's or the settings' name). Their text wins.
    public var editedBranch: String? = nil
    /// §82.4.2: the base branch the user picked (nil: the suggestion, `from(remoteDefault:remotes:)`).
    public var editedBase: String? = nil
    /// §82.4.2: the workbench folder the user typed or picked (nil: the rule's, else the workbench location's; emptied: the
    /// workbench location's, as the empty field's placeholder says).
    public var editedFolder: String? = nil

    /// nil when there is nothing to start from: no rule matches and the text holds no task id.
    public static func make(input text: String, rules: [TaskRule], settings: TaskStartSettings) -> TaskStartPlan? {
        let input = TaskRulePattern.input(text)
        guard !input.isEmpty else { return nil }
        let reference = TaskReference.parse(text)
        if let match = TaskRules.pick(rules, input: input) {
            let rule = match.rule
            let read: TaskStartRead
            switch rule.read {
            case .none: read = .none
            case .github: read = .github(ref: reference?.issueRef ?? input)
            case .mcp:
                let captured = Set(match.captures.keys)
                let wanted = (TaskRuleVariables.names(in: rule.branch) + TaskRuleVariables.names(in: rule.folder ?? "")
                              + TaskRuleVariables.names(in: rule.prompt ?? ""))
                var seen = Set<String>()
                let fields = wanted.filter { !captured.contains($0) && !TaskRuleVariables.builtIns.contains($0) && seen.insert($0).inserted }
                    .map { TaskReadField(name: $0, hint: rule.fieldHints[$0].flatMap { $0.isEmpty ? nil : $0 }) }
                read = .mcp(server: rule.mcpServer ?? "", fields: fields)
            }
            let base = rule.base?.trimmingCharacters(in: .whitespaces)
            return TaskStartPlan(input: input, reference: reference, match: match, settings: settings, location: rule.where, read: read,
                                 base: (base?.isEmpty ?? true) ? nil : base, autoSend: rule.autoSend)
        }
        guard let reference else { return nil }
        let read: TaskStartRead = reference.fetchesFromGitHub(platform: settings.platform) ? .github(ref: reference.issueRef ?? input) : .none
        return TaskStartPlan(input: input, reference: reference, match: nil, settings: settings, location: settings.location, read: read,
                             base: nil, autoSend: false)
    }

    /// The values the templates are rendered with.
    public func values(task: FetchedTask?, fields: [String: String] = [:], repoPath: String?, summary: String = "") -> TaskRuleValues {
        TaskRuleValues(captures: match?.captures ?? [:], fields: fields, id: task?.id ?? reference?.id ?? "", title: task?.title ?? "",
                       url: task?.url.isEmpty == false ? task!.url : (TaskRulePattern.isLink(input) ? input : reference?.url ?? ""),
                       repoPath: repoPath, summary: summary)
    }

    /// The branch: the one the user typed (§82), else the suggestion.
    public func branch(_ values: TaskRuleValues, labels: [String] = []) -> String {
        if let editedBranch { return TaskBranchName.clean(editedBranch) }
        return suggestedBranch(values, labels: labels)
    }

    /// The rule's (or the settings') branch — what the field shows until the user types their own (`{name}` for a value
    /// not known yet).
    public func suggestedBranch(_ values: TaskRuleValues, labels: [String] = []) -> String {
        guard let rule = match?.rule else {
            return TaskBranch.name(prefix: settings.branchPrefix, id: values.id.isEmpty ? "task" : values.id, title: values.title, labels: labels)
        }
        return TaskRuleTemplate.branch(rule.branch, values: values.all)
    }

    /// The workbench's folder: the one the user typed (§82), else the rule's; nil = the workbench location setting (§36.12)
    /// — a field the user emptied too (the check asks about that one; the rule's values are not asked for it, `missing`).
    public func folder(_ values: TaskRuleValues, branch: String) -> String? {
        if let editedFolder = editedFolder?.trimmingCharacters(in: .whitespacesAndNewlines) {
            return editedFolder.isEmpty ? nil : TaskRuleTemplate.folder(editedFolder, values: [:])
        }
        return ruleFolder(values, branch: branch)
    }

    /// The rule's folder rendered with `branch` (nil: the rule names none — the workbench location setting).
    public func ruleFolder(_ values: TaskRuleValues, branch: String) -> String? {
        guard let template = match?.rule.folder?.trimmingCharacters(in: .whitespaces), !template.isEmpty else { return nil }
        var all = values.all
        all["branch"] = branch
        return TaskRuleTemplate.folder(template, values: all)
    }

    /// The values the branch and folder still wait for (asked inline).
    public func missing(_ values: TaskRuleValues) -> [String] {
        guard let rule = match?.rule else { return [] }
        // A branch or a folder the user typed needs none of the rule's values (§82).
        let wanted = TaskRuleVariables.missing(branch: editedBranch == nil ? rule.branch : "", folder: editedFolder == nil ? rule.folder ?? "" : "",
                                               captures: [])
        return TaskRuleVariables.unknown(wanted, in: values.all)
    }

    /// The first prompt: the rule's template (or the built-in one) with `{summary}` and every value of the rule.
    public func prompt(_ values: TaskRuleValues, task: FetchedTask, readFailed: Bool = false) -> String {
        let template = match?.rule.prompt.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? settings.template
        let hint: String
        switch read {
        case .github:
            hint = TaskPrompt.hint(platform: .github, mcpServer: "", task: task, github: true)
        case let .mcp(server, _):
            hint = values.summary.isEmpty || readFailed ? TaskPrompt.hint(platform: .mcp, mcpServer: server, task: task, github: false) : ""
        case .none:
            hint = match == nil ? TaskPrompt.hint(platform: settings.platform, mcpServer: settings.mcpServer, task: task, github: false) : ""
        }
        var extra = values.all
        extra["summary"] = values.summary
        return TaskPrompt.render(template: template, task: task, hint: hint, extra: extra)
    }

    /// Where the branch starts and whether it is fetched first: the base the user picked (§82; fetched when it is one of
    /// `remotes`), else `<remote>/<base>` (the remote's default branch without a base) fetched, else the base as a local
    /// branch, else the current branch (nil). `remotes`: the remote-tracking branches the engine listed (nil / empty: not
    /// known).
    public func from(remoteDefault: String?, remotes: [String]?) -> (from: String?, fetch: Bool) {
        if let editedBase = editedBase?.trimmingCharacters(in: .whitespaces), !editedBase.isEmpty {
            return (editedBase, remotes?.contains(editedBase) == true)
        }
        let remote = remoteDefault?.split(separator: "/").first.map(String.init) ?? remotes?.first?.split(separator: "/").first.map(String.init)
        guard let base else {
            if let remoteDefault { return (remoteDefault, true) }
            return (nil, false)
        }
        if let remote {
            if base.hasPrefix(remote + "/") { return (base, true) }
            let tracking = "\(remote)/\(base)"
            // An empty list is an engine that has not listed its remote branches yet: as unknown.
            if remotes?.isEmpty ?? true || remotes?.contains(tracking) == true { return (tracking, true) }
        }
        return (base, false)
    }

    /// The base project: the rule's, else `project_match`'s guess, else the window's, else the most recent.
    public static func baseProject(rule: String?, guess: String?, window: String?, recent: [String]) -> String? {
        if let rule = rule?.trimmingCharacters(in: .whitespaces), !rule.isEmpty { return rule }
        return guess ?? window ?? recent.first
    }
}

// MARK: - The steps

/// One step of the run, in order.
public enum TaskRunStep: String, CaseIterable, Sendable {
    case clone, read, fetch, create, setup, open
}

public enum TaskRunStepState: Equatable, Sendable {
    /// §82.4.4: `failed` — the step that failed (never the one before it), its fix right under it.
    case waiting, running, done, failed
}

/// Where a run waits for the user.
public enum TaskRunStop: Equatable, Sendable {
    /// Values the branch / folder need: one inline field each, then 계속.
    case missing([String])
    /// The read failed: 다시 시도 or 직접 입력.
    case readFailed(String)
    /// The clone of the task's repository failed (its reason): 다시 시도.
    case cloneFailed(String)
    /// §82.4.4: a step was refused — marked ✕, with its fixes under it.
    case failed(TaskRunFailure)
    /// Esc / Cancel: what had not started is not done; a workbench already made stays.
    case cancelled(created: Bool)

    /// The step it marks ✕ (nil: a pause, not a failure).
    public var failedStep: TaskRunStep? {
        switch self {
        case .readFailed: .read
        case .cloneFailed: .clone
        case let .failed(failure): failure.step
        case .missing, .cancelled: nil
        }
    }
}

/// The steps of one run with a state each (§75.4.3).
public struct TaskRun: Equatable, Sendable {
    public private(set) var steps: [TaskRunStep]
    public private(set) var states: [TaskRunStep: TaskRunStepState] = [:]
    /// §82.4.1: how the task starts (the current branch makes nothing: no fetch, no create).
    public private(set) var mode: TaskStartMode
    /// The base shown on the fetch step (`origin/develop`).
    public var base: String?
    /// A stop that is a failure marks its step ✕ (§82.4.4) — and a refusal that came before the fetch leaves that step
    /// waiting: it never ran (§82.1's order).
    public var stop: TaskRunStop? {
        didSet {
            guard let step = stop?.failedStep else { return }
            mark(step)
            if case let .failed(failure)? = stop, failure.beforeFetch, step != .fetch, states[.fetch] != nil { states[.fetch] = .waiting }
        }
    }
    /// The branch was there without a worktree: it was checked out (§75.4.5 "있던 브랜치를 열었어요").
    public var existingBranch = false
    /// §82.4.3: the create step checks out the existing branch ("그 브랜치 열기", `switch_branch`).
    public var opensExisting = false
    /// §82: what the new branch did with uncommitted changes (left on the old branch, or brought), shown under its step.
    public var changed: TaskBranchChanged?
    /// §82.4.3: the folder was taken — the workbench was made in this free one instead, shown under its step.
    public var freeFolder: String?
    /// Where the clone is (`project_clone_progress`), shown beside its step.
    public private(set) var cloneProgress: ProjectCloneProgress?

    /// `clone`: the task's repository is cloned first (no recent project has it, §74.4); `read`: a read runs first; `fetch`:
    /// the base (a remote-tracking branch) is fetched first; `setup`: the project has a setup command (workbenches only).
    public init(clone: Bool = false, read: Bool, fetch base: String?, location: TaskStartLocation, setup: Bool) {
        self.init(clone: clone, read: read, fetch: base, mode: TaskStartMode(location), setup: setup)
    }

    /// §82.4.1: the current branch has no fetch and no create — the read, then the open.
    public init(clone: Bool = false, read: Bool, fetch base: String?, mode: TaskStartMode, setup: Bool) {
        var steps: [TaskRunStep] = []
        if clone { steps.append(.clone) }
        if read { steps.append(.read) }
        if mode != .current {
            if base != nil { steps.append(.fetch) }
            steps.append(.create)
            if setup, mode == .workbench { steps.append(.setup) }
        }
        steps.append(.open)
        self.steps = steps
        self.mode = mode
        self.base = mode == .current ? nil : base
        for step in steps { states[step] = .waiting }
    }

    /// Where the work goes (the current branch: this window's, as a branch).
    public var location: TaskStartLocation { mode.location ?? .branch }

    public func state(_ step: TaskRunStep) -> TaskRunStepState { states[step] ?? .waiting }

    /// The step that runs now.
    public var running: TaskRunStep? { steps.first { states[$0] == .running } }

    /// `step` starts: every step before it is done, every one after it waits (a fix starts a failed step again).
    public mutating func begin(_ step: TaskRunStep) {
        guard let index = steps.firstIndex(of: step) else { return }
        for earlier in steps[..<index] { states[earlier] = .done }
        states[step] = .running
        for later in steps[(index + 1)...] { states[later] = .waiting }
        stop = nil
    }

    /// `step` failed: the steps before it are done, it is ✕, the ones after it wait.
    private mutating func mark(_ step: TaskRunStep) {
        guard let index = steps.firstIndex(of: step) else { return }
        for earlier in steps[..<index] { states[earlier] = .done }
        states[step] = .failed
        for later in steps[(index + 1)...] { states[later] = .waiting }
    }

    /// `step` and every step before it are done.
    public mutating func complete(_ step: TaskRunStep) {
        guard let index = steps.firstIndex(of: step) else { return }
        for done in steps[...index] { states[done] = .done }
    }

    /// The read is not wanted any more (직접 입력): it counts as done.
    public mutating func skipRead() {
        if steps.contains(.read) { states[.read] = .done }
    }

    /// `workbench_progress` of the create on its way: fetch → create → copy / setup → done.
    public mutating func apply(_ step: WorkbenchStep) {
        switch step {
        case .fetch: if steps.contains(.fetch) { begin(.fetch) }
        case .create: begin(.create)
        case .copy, .setup: steps.contains(.setup) ? begin(.setup) : begin(.create)
        case .done: complete(steps.contains(.setup) ? .setup : .create)
        }
    }

    /// `project_clone_progress` of the clone on its way (ignored once the clone is over).
    public mutating func apply(_ progress: ProjectCloneProgress?) {
        guard states[.clone] == .running else { return }
        cloneProgress = progress
    }

    /// The workbench (or branch) is made: Cancel from now on leaves it.
    public var created: Bool { states[.create] == .done }

    public var finished: Bool { states[.open] == .done }

    /// The step's line in the sheet.
    public func label(_ step: TaskRunStep) -> String {
        switch step {
        case .clone: String(localized: "Cloning the repository…", bundle: .module)
        case .read: String(localized: "Reading the task…", bundle: .module)
        case .fetch: String(localized: "Getting the latest code (\(base ?? ""))…", bundle: .module)
        case .create:
            if mode == .workbench { String(localized: "Creating the workbench…", bundle: .module) }
            else if opensExisting { String(localized: "Checking out the branch…", bundle: .module) }
            else { String(localized: "Creating the branch…", bundle: .module) }
        case .setup: String(localized: "Running the setup command…", bundle: .module)
        case .open: String(localized: "Opening…", bundle: .module)
        }
    }

    /// What the step came to, under its line once it is done: where the changes went, the free folder used.
    public func note(_ step: TaskRunStep) -> String? {
        guard step == .create, states[.create] == .done else { return nil }
        if let freeFolder {
            return String(localized: "The folder was taken — made \(URL(fileURLWithPath: freeFolder).lastPathComponent) instead", bundle: .module)
        }
        return changed?.note
    }

    /// What follows the step's line while it runs: the clone's phase and percent (`Receiving objects… 43 %`).
    public func detail(_ step: TaskRunStep) -> String? {
        guard step == .clone, states[.clone] == .running, stop == nil, let cloneProgress else { return nil }
        return "\(CloneProjectText.phase(cloneProgress.phase)) \(cloneProgress.percent)%"
    }
}

// MARK: - Handing the first prompt to the window that opens

/// The first prompt of a task on its way to the window that opens its workbench (or its project): whether that window
/// sends it (`autoSend`) and, for a project opened by the run, the prompt itself. Process-wide, taken once; 15 minutes.
@MainActor
public final class TaskStartHandoff {
    public static let shared = TaskStartHandoff()
    static let lifetime: TimeInterval = 15 * 60

    private var autoSend: [String: Date] = [:]
    private var prompts: [String: (text: String, send: Bool, at: Date)] = [:]

    public init() {}

    /// The workbench at `folder` sends the draft its engine hands over (`task_started {draft}`) instead of leaving it.
    public func sendDraft(for folder: URL, now: Date = Date()) {
        autoSend[AppSettings.projectKey(folder)] = now
    }

    public func takeSendDraft(for folder: URL, now: Date = Date()) -> Bool {
        guard let at = autoSend.removeValue(forKey: AppSettings.projectKey(folder)) else { return false }
        return abs(now.timeIntervalSince(at)) <= Self.lifetime
    }

    /// The window that opens `folder` next puts `text` into its chat (sends it with `send`).
    public func post(_ text: String, send: Bool, for folder: URL, now: Date = Date()) {
        prompts[AppSettings.projectKey(folder)] = (text, send, now)
    }

    public func takePrompt(for folder: URL, now: Date = Date()) -> (text: String, send: Bool)? {
        guard let entry = prompts.removeValue(forKey: AppSettings.projectKey(folder)), abs(now.timeIntervalSince(entry.at)) <= Self.lifetime else { return nil }
        return (entry.text, entry.send)
    }
}

// MARK: - A step that failed (§82.4.4)

/// One way out of a failed step, offered right under it.
public enum TaskRunFix: Equatable, Sendable, Hashable {
    /// 다시 시도: the step again, as it was.
    case retry
    /// 가지고 있는 <base>로 시작: the same start without the fetch, from the copy of the base the project has.
    case withoutFetch(String)
    /// <current>에 두기로 시작: the changes are left on the current branch.
    case leave(on: String)
    /// 새 브랜치로 가져가기로 시작: the changes come along.
    case bring
    /// 새 폴더로 시작: a workbench instead — this folder stays as it is.
    case newFolder
    /// 지금 브랜치 그대로: the current branch, nothing made.
    case currentBranch
    /// <free>(으)로 만들기: the workbench in this free folder.
    case folder(String)
    /// 열기: the folder that already has it.
    case open(String)
    /// 그 브랜치 열기: the branch that is there, checked out.
    case openExisting
    /// 다른 이름 쓰기: this free name instead.
    case otherName(String)
    /// <remote>에서 시작: the base is the remote branch of the task branch's name (it is made from it and tracks it — on
    /// origin; another remote's is not tracked, §82.3).
    case fromRemote(String)

    public var label: String {
        switch self {
        case .retry: String(localized: "Try Again", bundle: .module)
        case let .withoutFetch(base): String(localized: "Start from the \(base) You Have", bundle: .module)
        case let .leave(on): String(localized: "Start, Leaving Them on \(on)", bundle: .module)
        case .bring: String(localized: "Start, Bringing Them Along", bundle: .module)
        case .newFolder: String(localized: "Start in a New Folder", bundle: .module)
        case .currentBranch: TaskStartMode.current.title
        case let .folder(path): String(localized: "Make \(URL(fileURLWithPath: path).lastPathComponent) Instead", bundle: .module)
        case .open: String(localized: "Open", bundle: .module)
        case .openExisting: String(localized: "Open That Branch", bundle: .module)
        case .otherName: String(localized: "Use Another Name", bundle: .module)
        case let .fromRemote(remote): String(localized: "Start from \(remote)", bundle: .module)
        }
    }

    public var help: String {
        switch self {
        case .retry: String(localized: "Runs this step again", bundle: .module)
        case let .withoutFetch(base):
            String(localized: "Starts from the copy of \(base) this project already has — it may be behind the remote", bundle: .module)
        case let .leave(on): String(localized: "Sets your changes aside on \(on) and starts — back on \(on), Restore puts them back", bundle: .module)
        case .bring: String(localized: "Brings your changes to the new branch and starts", bundle: .module)
        case .newFolder: String(localized: "Starts in a workbench of its own — this folder stays as it is", bundle: .module)
        case .currentBranch: String(localized: "Starts on the branch that is checked out — nothing is made or switched", bundle: .module)
        case let .folder(path): path
        case let .open(path): path
        case .openExisting: String(localized: "Checks out the branch that is there and starts on it", bundle: .module)
        case let .otherName(name): String(localized: "Starts with the branch name \(name)", bundle: .module)
        case let .fromRemote(remote):
            TaskStartNotice.otherRemote(remote) == nil
                ? String(localized: "Makes the branch from \(remote) so it tracks it — the latest is fetched first", bundle: .module)
                : String(localized: "Makes the branch from \(remote) without tracking it — pushes go to origin. The latest is fetched first", bundle: .module)
        }
    }
}

/// §82.4.4: the step that failed (✕), why in the user's words, the files it is about and the ways out.
public struct TaskRunFailure: Equatable, Sendable {
    public var step: TaskRunStep
    public var why: String
    public var paths: [String]
    public var fixes: [TaskRunFix]
    /// The engine refused before the fetch it was asked for (a name git refuses, the guard, a folder or worktree already
    /// there — §82.1's order): the fetch step stays waiting, never ✓.
    public var beforeFetch = false

    public init(step: TaskRunStep, why: String, paths: [String] = [], fixes: [TaskRunFix] = [.retry]) {
        self.step = step
        self.why = why
        self.paths = paths
        self.fixes = fixes
    }
}

/// What a start sent and knows when its create failed — what the fixes are made of.
public struct TaskRunFailureContext: Equatable, Sendable {
    public var mode: TaskStartMode
    /// The base the start sent (`origin/develop`); nil: the current branch.
    public var from: String?
    /// The base was fetched first.
    public var fetched: Bool
    /// The base project has a copy of `from` to start from without the fetch.
    public var hasBase: Bool
    /// The checked-out branch of the base project.
    public var current: String?
    /// What was sent about uncommitted changes.
    public var changes: BranchChanges?
    /// The first free folder (a folder already there).
    public var free: String?

    public init(mode: TaskStartMode, from: String? = nil, fetched: Bool = false, hasBase: Bool = false, current: String? = nil,
                changes: BranchChanges? = nil, free: String? = nil) {
        self.mode = mode
        self.from = from
        self.fetched = fetched
        self.hasBase = hasBase
        self.current = current
        self.changes = changes
        self.free = free
    }
}

public extension TaskRunFailure {
    /// §82.4.4: a refusal of the run's create (`create_branch`, `switch_branch`, `workbench_create`) as the step it failed
    /// on and its fixes. A branch's create step covers the fetch it asked for: `fetch_failed` is the fetch step's, anything
    /// else the create step's.
    static func make(_ error: EngineClientError, _ context: TaskRunFailureContext) -> TaskRunFailure {
        var failure = refusal(error, context)
        failure.beforeFetch = ["invalid_branch_name", "switch_blocked", "branch_in_use", "path_exists"].contains(error.refusalCode ?? "")
        return failure
    }

    private static func refusal(_ error: EngineClientError, _ context: TaskRunFailureContext) -> TaskRunFailure {
        let code = error.refusalCode
        var message = ""
        var paths: [String] = []
        if case let .refused(raw, _, refusedPaths, _) = error {
            message = raw
            paths = refusedPaths
        }
        let detail = code.map { EngineMessages.detail(of: message, code: $0) } ?? ""
        let newFolder: [TaskRunFix] = context.mode == .branch ? [.newFolder] : []
        switch code {
        case "fetch_failed":
            let why = detail.isEmpty ? String(localized: "Couldn't get the latest code", bundle: .module)
                : String(localized: "Couldn't get the latest code: \(detail)", bundle: .module)
            var fixes: [TaskRunFix] = [.retry]
            if context.hasBase, let from = context.from { fixes.append(.withoutFetch(from)) }
            return TaskRunFailure(step: context.fetched ? .fetch : .create, why: why, fixes: fixes)
        case "changes_conflict":
            // Bringing failed: leaving still works. Leaving failed (a file the ignore patterns keep): so would bringing.
            let fixes: [TaskRunFix] = context.changes == .leave ? newFolder : [.leave(on: context.current ?? "HEAD")] + newFolder
            return TaskRunFailure(step: .create, why: error.userMessage, paths: paths, fixes: fixes)
        case "stash_failed":
            return TaskRunFailure(step: .create, why: error.userMessage, fixes: [.bring] + newFolder)
        case "path_exists":
            return TaskRunFailure(step: .create, why: error.userMessage, fixes: context.free.map { [.folder($0)] } ?? [.retry])
        case "branch_in_use":
            let path = AppState.inUsePath(error) ?? detail
            return TaskRunFailure(step: .create, why: TaskStartNotice.workbenchExists(path).text, fixes: path.isEmpty ? [] : [.open(path)])
        case "switch_blocked":
            return TaskRunFailure(step: .create, why: error.userMessage, fixes: [.retry] + newFolder)
        default:
            return TaskRunFailure(step: .create, why: error.userMessage, paths: paths, fixes: [.retry])
        }
    }

    /// §82.4.3 at Start: what the check found just before the create (the read may have changed the branch) as the create
    /// step's failure; nil when nothing blocks.
    static func make(_ notice: TaskStartNotice) -> TaskRunFailure? {
        guard notice.blocksStart else { return nil }
        switch notice {
        case let .branchExists(_, free): return TaskRunFailure(step: .create, why: notice.text, fixes: [.openExisting, .otherName(free)])
        case let .branchOnRemote(_, remote, free): return TaskRunFailure(step: .create, why: notice.text, fixes: [.fromRemote(remote), .otherName(free)])
        case .branchIsCurrent: return TaskRunFailure(step: .create, why: notice.text, fixes: [.currentBranch])
        case let .branchElsewhere(_, path, free): return TaskRunFailure(step: .create, why: notice.text, fixes: [.open(path), .otherName(free)])
        case let .workbenchExists(path): return TaskRunFailure(step: .create, why: notice.text, fixes: [.open(path)])
        case .reviewPending, .working: return TaskRunFailure(step: .create, why: notice.text, fixes: [.retry, .newFolder])
        case .folderUnusable: return TaskRunFailure(step: .create, why: notice.text, fixes: [])
        case .uncommitted, .opensExisting, .startsFromRemote, .freeFolder: return nil
        }
    }
}

// MARK: - What the run asks the engine

/// How `workbench_create` for a task ended.
public enum TaskWorkbenchOutcome: Equatable, Sendable {
    /// Made (or `existingBranch`: a branch that was there, checked out into it).
    case created(URL, existingBranch: Bool)
    /// This branch already has a worktree there (`branch_in_use:<path>`): open it instead.
    case exists(String)
    /// Refused (`TaskRunFailure.make` says which step and the way out).
    case refused(EngineClientError)
}

/// How `create_branch` / `switch_branch` for a task ended.
public enum TaskBranchOutcome: Equatable, Sendable {
    /// Made (or checked out); what happened to uncommitted changes, when there were any.
    case created(TaskBranchChanged?)
    /// Refused (`TaskRunFailure.make` says which step and the way out).
    case refused(EngineClientError)
}

/// What a made branch did with the changes (§82), for the note under the create step.
public enum TaskBranchChanged: Equatable, Sendable {
    /// Set aside on `on` (the stash commit, when the engine said it).
    case left(on: String, stash: String?)
    case brought

    public var note: String {
        switch self {
        case let .left(on, _): String(localized: "Your changes were left on \(on) — switch back to it to restore them", bundle: .module)
        case .brought: String(localized: "Your changes came along to the new branch", bundle: .module)
        }
    }
}

/// How the clone of a task's repository ended.
public enum TaskCloneOutcome: Equatable, Sendable {
    /// Cloned and open in this engine.
    case cloned(URL)
    /// A recent project has the repository after all (`project_clone_preview`'s `matches`): nothing was cloned.
    case existing(URL)
    case cancelled
    case failed(String)
}

/// How a task's read ended.
public enum TaskReadOutcome: Equatable, Sendable {
    case read(FetchedTask, fields: [String: String], summary: String)
    /// The engine cannot read tasks (before §75): the values are asked inline.
    case unsupported
    case failed(String)
}

extension AppState {
    /// The read of the plan: `task_fetch` for a GitHub issue, `task_read` through an MCP server (§75.2).
    public func readTask(_ read: TaskStartRead, reference: TaskReference?) async -> TaskReadOutcome {
        switch read {
        case .none:
            return .read(FetchedTask(id: reference?.id ?? "", url: reference?.url ?? ""), fields: [:], summary: "")
        case let .github(ref):
            do {
                return .read(try await fetchTask(ref: ref), fields: [:], summary: "")
            } catch {
                return .failed(error.localizedDescription)
            }
        case let .mcp(server, fields):
            do {
                let reply = try await typedReply(.taskRead(ref: reference?.url ?? reference?.raw ?? "", server: server, fields: fields))
                guard case let .taskRead(r) = reply else { throw EngineClientError.unexpectedReply(String(describing: reply)) }
                let task = FetchedTask(id: reference?.id ?? "", title: r.title, url: reference?.url ?? "")
                return .read(task, fields: r.fields, summary: r.summary)
            } catch let error as EngineClientError {
                if error.refusalCode == "unknown_command" { return .unsupported }
                return .failed(TaskRunText.readRefusal(error))
            } catch {
                return .failed(error.localizedDescription)
            }
        }
    }

    /// §75.4: the repository the task names (no recent project has it, §74.4) cloned into the folder for new projects and
    /// opened in this engine — the run goes on from it. `paths`: the recent projects (one that has it is used instead).
    public func cloneForTask(url: String, paths: [String]) async -> TaskCloneOutcome {
        let preview: ProjectClonePreviewReply
        switch await clonePreview(url: url, name: nil, paths: paths) {
        case let .unavailable(why): return .failed(why)
        case let .ready(reply): preview = reply
        }
        if let existing = preview.matches.first { return .existing(URL(fileURLWithPath: existing)) }
        switch await cloneProject(url: url, name: nil, branch: nil, expected: URL(fileURLWithPath: preview.path)) {
        case .opened: return .cloned(URL(fileURLWithPath: projectInfo?.path ?? preview.path))
        case .cancelled: return .cancelled
        case let .failed(why): return .failed(why)
        }
    }

    /// `workbench_create` for a task: from `from` (fetched first with `fetch`; with `requireFetch` a failed fetch is
    /// refused, §82), into `path` when the rule or the user names one, the first prompt handed over as a draft (the new
    /// window sends it when the rule says so, `TaskStartHandoff`).
    public func createTaskWorkbench(branch: String, from: String?, fetch: Bool, requireFetch: Bool = false, path: String?,
                                    prompt: String) async -> TaskWorkbenchOutcome {
        guard projectInfo != nil else { return .refused(.refused("no_project")) }
        flow.beginCreate(branch: branch)
        defer { flow.endCreate() }
        await sendFlowSettings()
        let task = prompt.isEmpty ? nil : WorkbenchTask(text: prompt, draft: true)
        do {
            let options = WorkbenchCreateOptions(fetch: fetch ? true : nil, task: task, requireFetch: fetch && requireFetch ? true : nil)
            let reply = try await typedReply(.workbenchCreate(branch: branch, from: from, path: path, options: options))
            var existing = false
            if case let .result(_, _, _, _, _, _, extras) = reply { existing = extras?.existingBranch == true }
            if replySink == nil { await settle() }
            if !workbenches.list.contains(where: { $0.branch == branch }), replySink == nil { await refreshWorkbenches() }
            let made = workbenches.list.first { $0.branch == branch }?.path ?? flow.createdPath ?? path
            guard let made else { return .refused(.refused(String(localized: "Could not create the workbench", bundle: .module))) }
            return .created(URL(fileURLWithPath: made), existingBranch: existing)
        } catch let error as EngineClientError {
            if error.refusalCode == "branch_in_use", let path = Self.inUsePath(error) ?? workbenches.list.first(where: { $0.branch == branch })?.path {
                return .exists(path)
            }
            return .refused(error)
        } catch {
            return .refused(.refused(error.localizedDescription))
        }
    }

    /// The worktree a `branch_in_use:<path>` refusal names.
    nonisolated static func inUsePath(_ error: EngineClientError) -> String? {
        guard case let .refused(message, _, paths, _) = error else { return nil }
        if let colon = message.firstIndex(of: ":"), message.hasPrefix("branch_in_use") {
            let path = message[message.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if !path.isEmpty { return path }
        }
        return paths.first
    }

    /// `create_branch` for a task in this window, from `from` (fetched first with `fetch`; with `requireFetch` a failed
    /// fetch is refused, §82); `changes` (§82): what uncommitted changes do — the sheet's choice, always sent.
    public func createTaskBranch(_ name: String, from: String?, fetch: Bool, requireFetch: Bool = false,
                                 changes: BranchChanges? = nil) async -> TaskBranchOutcome {
        guard projectInfo != nil else { return .refused(.refused("no_project")) }
        if branchCreateBlocker() == .running { return .refused(.refused("switch_blocked:running", code: "switch_blocked")) }
        return await taskBranchCommand(.createBranch(name: name, from: from, fetch: fetch ? true : nil, changes: changes,
                                                     requireFetch: fetch && requireFetch ? true : nil))
    }

    /// §82.4.3 "그 브랜치 열기": `switch_branch {name, changes}` — the branch that is there, checked out for the task.
    public func switchTaskBranch(_ name: String, changes: BranchChanges? = nil) async -> TaskBranchOutcome {
        guard projectInfo != nil else { return .refused(.refused("no_project")) }
        return await taskBranchCommand(.switchBranch(name: name, changes: changes))
    }

    private func taskBranchCommand(_ command: EngineCommand) async -> TaskBranchOutcome {
        let on = projectInfo?.branch ?? "HEAD"
        do {
            let reply = try await typedReply(command)
            var extras: ResultExtras?
            if case let .result(_, _, _, _, _, _, e) = reply { extras = e }
            if replySink == nil { await settle() }
            switch extras?.changes {
            case "left": return .created(.left(on: on, stash: extras?.stash))
            case "brought": return .created(.brought)
            default: return .created(nil)
            }
        } catch let error as EngineClientError {
            return .refused(error)
        } catch {
            return .refused(.refused(error.localizedDescription))
        }
    }

    /// After the branch: a fresh chat when the current one holds a conversation, then the first prompt — sent when `send`.
    public func startTaskChat(prompt: String, send: Bool) async -> String? {
        let current = sessions.first { $0.id == currentSessionId }
        var terminal = current?.kind == .terminal
        if StartScreen.needsNewChat(current: current) {
            guard await newChat() else { return lastError ?? String(localized: "Could not open a new chat", bundle: .module) }
            terminal = defaultChatKind == .terminal
        }
        deliverFirstPrompt(prompt, terminal: terminal, send: send)
        return nil
    }
}

// MARK: - Words

public enum TaskRunText {
    /// `task_read`'s refusals in the user's words.
    static func readRefusal(_ error: EngineClientError) -> String {
        guard case let .refused(message, code, _, _) = error else { return error.userMessage }
        let full = code.map { _ in message } ?? message
        if full.hasPrefix("task_read_failed:mcp_server_missing:") {
            let name = String(full.dropFirst("task_read_failed:mcp_server_missing:".count))
            return String(localized: "this project has no MCP server named \(name)", bundle: .module)
        }
        if full == "task_read_failed:timeout" { return String(localized: "Claude did not answer within 2 minutes", bundle: .module) }
        if full.hasPrefix("task_read_failed:") { return String(full.dropFirst("task_read_failed:".count)) }
        if (code ?? EngineMessages.codeWord(full)) == "bad_task_read" {
            return String(localized: "the rule names no MCP server", bundle: .module)
        }
        return error.userMessage
    }
}
