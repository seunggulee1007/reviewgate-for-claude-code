import Foundation

// MARK: task-rule-folder — docs/PROTOCOL.md §82.4.7: a rule's folder is the NEW folder made for each task. A template with no
// per-task part — none of `{id}`, `{branch}` or a capture the branch template also uses — makes the same folder for every
// task (the second start would find it taken); the rule editor says so and offers the fix: `-{<that capture>}` appended (the
// first capture the branch uses), else `-{id}`. An empty folder uses the workbench location setting, a folder per branch.

public extension TaskRule {
    /// The folder template gives every task the same folder (false for an empty one).
    var folderIsSameForEveryTask: Bool {
        guard let folder = folder?.trimmingCharacters(in: .whitespaces), !folder.isEmpty else { return false }
        let used = Set(TaskRuleVariables.names(in: folder))
        if used.contains("id") || used.contains("branch") { return false }
        return branchCaptures.allSatisfy { !used.contains($0) }
    }

    /// The part the fix appends: `-{<the first capture the branch uses>}`, else `-{id}`.
    var perTaskFolderPart: String {
        "-{\(branchCaptures.first ?? "id")}"
    }

    /// The folder with the per-task part appended (nil: it is per task already).
    var perTaskFolder: String? {
        guard folderIsSameForEveryTask, let folder = folder?.trimmingCharacters(in: .whitespaces) else { return nil }
        var base = folder
        while base.count > 1, base.hasSuffix("/") { base.removeLast() }
        return base + perTaskFolderPart
    }

    /// The pattern's captures the branch template uses, in the branch's order.
    private var branchCaptures: [String] {
        let captures = Set(TaskRulePattern.captureNames(match))
        return TaskRuleVariables.names(in: branch).filter { captures.contains($0) }
    }
}
