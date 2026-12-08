import Foundation

// MARK: task-rule-folder — docs/PROTOCOL.md §82.4.7: a rule's folder is the NEW folder made for each task. A template with no
// per-task part — none of `{id}`, `{branch}`, `{title}` or the pattern's last capture (where a link puts the task's own
// number) — makes the same folder for every task (the second start would find it taken); the rule editor says so and offers
// the fix: `-{id}` appended (the task's key or number, `TaskReference`). An empty folder uses the workbench location
// setting, a folder per branch.

public extension TaskRule {
    /// The folder template gives every task the same folder (false for an empty one).
    var folderIsSameForEveryTask: Bool {
        guard let folder = folder?.trimmingCharacters(in: .whitespaces), !folder.isEmpty else { return false }
        let used = Set(TaskRuleVariables.names(in: folder))
        if !used.isDisjoint(with: ["id", "branch", "title"]) { return false }
        // A capture before a pattern's last one (a project key, an organization) is the same for every task of it.
        return used.isDisjoint(with: taskCaptures)
    }

    /// Each pattern line's last capture — where a link puts the task's own key or number.
    private var taskCaptures: Set<String> {
        Set(match.components(separatedBy: .newlines).compactMap { TaskRulePattern.captureNames($0).last })
    }

    /// The part the fix appends: the task's key or number — never a capture that may be the project's.
    var perTaskFolderPart: String { "-{id}" }

    /// The folder with the per-task part appended (nil: it is per task already).
    var perTaskFolder: String? {
        guard folderIsSameForEveryTask, let folder = folder?.trimmingCharacters(in: .whitespaces) else { return nil }
        var base = folder
        while base.count > 1, base.hasSuffix("/") { base.removeLast() }
        return base + perTaskFolderPart
    }
}
