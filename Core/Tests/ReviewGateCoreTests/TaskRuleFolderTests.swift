import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §82.4.7: a rule's folder is the new folder made for each task — one without `{id}`, `{branch}`, `{title}`
/// or the pattern's last capture is the same for every task, and the fix appends `-{id}`.
@Suite struct TaskRuleFolderTests {
    private func rule(folder: String?, branch: String = "feature/{project}/{taskId}",
                      match: String = "https://tasks.example.com/task/{projectId}/{taskId}") -> TaskRule {
        TaskRule(match: match, branch: branch, folder: folder)
    }

    @Test func perTaskFolders() {
        for folder in ["{repoParent}/{repo}-wt/{branch}", "{repoParent}/{project}-{id}", "/work/wt/{taskId}", "~/wt/{id}", "/work/wt/{title}"] {
            #expect(!rule(folder: folder).folderIsSameForEveryTask, "\(folder)")
            #expect(rule(folder: folder).perTaskFolder == nil)
        }
        // The pattern's last capture is the task's own even when the branch does not use it.
        #expect(!rule(folder: "/work/wt/{taskId}", branch: "feature/{id}").folderIsSameForEveryTask)
        // {title} is the task's own: per task with a branch that uses no capture.
        #expect(!rule(folder: "{repoParent}/{repo}-{title}", branch: "feature/{id}").folderIsSameForEveryTask)
        // Empty: the workbench location setting, a folder per branch.
        #expect(!rule(folder: nil).folderIsSameForEveryTask && !rule(folder: "  ").folderIsSameForEveryTask)
    }

    @Test func theSameFolderForEveryTaskAndItsFix() {
        // {project} is read from the task, not a capture: the same for every task of a project.
        let same = rule(folder: "{repoParent}/{project}")
        #expect(same.folderIsSameForEveryTask)
        #expect(same.perTaskFolderPart == "-{id}" && same.perTaskFolder == "{repoParent}/{project}-{id}")
        // A capture before the pattern's last one (the project's) says nothing per task.
        #expect(rule(folder: "/work/{projectId}").folderIsSameForEveryTask)
        // The project key first in the branch: the fix is the task's id, never that key — and the key alone stays flagged.
        let keyed = rule(folder: "{repoParent}/{repo}", branch: "feature/{projectCode}-{taskId}",
                         match: "https://tasks.example.com/project/{projectCode}/task/{taskId}")
        #expect(keyed.folderIsSameForEveryTask && keyed.perTaskFolder == "{repoParent}/{repo}-{id}")
        var byKey = keyed
        byKey.folder = "{repoParent}/{repo}-{projectCode}"
        #expect(byKey.folderIsSameForEveryTask)
        byKey.folder = "{repoParent}/{repo}-{taskId}"
        #expect(!byKey.folderIsSameForEveryTask)
        // No capture in the branch: -{id}; a trailing / is not kept.
        let plain = rule(folder: "/work/wt/", branch: "feature/{id}")
        #expect(plain.perTaskFolder == "/work/wt-{id}")
        #expect(rule(folder: "/work/wt", branch: "fix/{title}", match: "ACME-{n}").perTaskFolder == "/work/wt-{id}")
        // The fixed folder is per task.
        var fixed = same
        fixed.folder = same.perTaskFolder
        #expect(!fixed.folderIsSameForEveryTask)
    }
}
