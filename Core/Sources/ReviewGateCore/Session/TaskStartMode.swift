import Foundation

// MARK: task-start-mode — docs/PROTOCOL.md §82.4.1: how a task starts is the sheet's choice, one of three — a new branch in
// the base project's window, a new folder (a workbench) with its own branch and window, or the current branch as it is.
// Preselected from the matching rule, else the base project's last choice, else the Tasks settings; a change applies to this
// run and becomes the project's last choice. A base that is not a git repository offers only the third.

/// §82.4.1: how a task starts.
public enum TaskStartMode: String, Codable, CaseIterable, Sendable, Identifiable {
    /// 새 브랜치 · 이 창: a branch from the base branch; the base project's window switches to it.
    case branch
    /// 새 폴더 · 워크벤치: a folder of its own (a git worktree) with its own branch and window.
    case workbench
    /// 지금 브랜치 그대로: no branch, no switch — the first prompt starts on the checked-out branch.
    case current

    public var id: String { rawValue }

    public init(_ location: TaskStartLocation) {
        switch location {
        case .branch: self = .branch
        case .workbench: self = .workbench
        }
    }

    /// The location a rule or the settings would say (nil: the current branch, which makes nothing).
    public var location: TaskStartLocation? {
        switch self {
        case .branch: .branch
        case .workbench: .workbench
        case .current: nil
        }
    }

    /// The segment's first words ("새 브랜치").
    public var title: String {
        switch self {
        case .branch: String(localized: "New branch", bundle: .module)
        case .workbench: String(localized: "New folder", bundle: .module)
        case .current: String(localized: "Current branch as it is", bundle: .module)
        }
    }

    /// What follows the title in the segment ("이 창"); nil for the current branch.
    public var detail: String? {
        switch self {
        case .branch: String(localized: "this window", bundle: .module)
        case .workbench: String(localized: "workbench", bundle: .module)
        case .current: nil
        }
    }

    /// The segment's whole label: "새 브랜치 · 이 창".
    public var label: String { detail.map { "\(title) · \($0)" } ?? title }

    /// The one line under the choice. `base`: the base branch shown in its field; `current`: the checked-out branch.
    public func summary(base: String?, current: String?) -> String {
        let here = current ?? "HEAD"
        switch self {
        case .branch: return String(localized: "Makes a branch from \(base ?? here); this window switches to it", bundle: .module)
        case .workbench: return String(localized: "A folder, branch and window of its own — this folder's changes stay as they are", bundle: .module)
        case .current: return String(localized: "No new branch, no switch: starts on \(here)", bundle: .module)
        }
    }

    /// Why it cannot be chosen for the base project (nil: it can) — a folder that is not a git repository has no branch to
    /// make or switch. `git` nil: not known yet (everything is offered).
    public func unavailable(git: Bool?) -> String? {
        guard self != .current, git == false else { return nil }
        return TaskStartModeText.notGit
    }
}

public enum TaskStartModeText {
    public static var notGit: String { String(localized: "Not a git repository", bundle: .module) }
}

public extension TaskStartPlan {
    /// §82.4.1: the way to start the sheet shows first — the matching rule's, else the base project's `last` choice, else the
    /// Tasks settings' location.
    func preselectedMode(last: TaskStartMode?) -> TaskStartMode {
        if let rule = match?.rule { return TaskStartMode(rule.where) }
        return last ?? TaskStartMode(settings.location)
    }
}

public extension AppSettings.Key {
    /// §82.4.1: JSON `[projectKey: "branch" | "workbench" | "current"]` — the last way a task started per base project.
    static let projectTaskStartMode = "projectTaskStartMode"
}

public extension AppSettings {
    /// §82.4.1: the base project's last way to start a task (nil: none yet).
    static func taskStartMode(root: String?, defaults: UserDefaults = .standard) -> TaskStartMode? {
        guard let root else { return nil }
        return projectChoiceTable(Key.projectTaskStartMode, defaults)[projectChoiceKey(root)].flatMap(TaskStartMode.init(rawValue:))
    }

    static func setTaskStartMode(_ mode: TaskStartMode, root: String?, defaults: UserDefaults = .standard) {
        guard let root else { return }
        setProjectChoice(mode.rawValue, root: root, key: Key.projectTaskStartMode, defaults)
    }

    /// The key of a base project in the task start's per-project tables (its standardized path).
    internal static func projectChoiceKey(_ root: String) -> String { projectKey(URL(fileURLWithPath: root)) }

    /// A `[projectKey: String]` table; a value an older or newer version wrote that this one does not know is kept, unused.
    internal static func projectChoiceTable(_ key: String, _ defaults: UserDefaults) -> [String: String] {
        guard let data = defaults.data(forKey: key) else { return [:] }
        return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
    }

    internal static func setProjectChoice(_ value: String, root: String, key: String, _ defaults: UserDefaults) {
        var table = projectChoiceTable(key, defaults)
        table[projectChoiceKey(root)] = value
        if let data = try? JSONEncoder().encode(table) { defaults.set(data, forKey: key) }
    }
}
