import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §82.4.7: a rule's folder is the new folder made for each task — one without `{id}`, `{branch}` or a
/// capture the branch also uses is the same for every task, and the fix appends the per-task part.
@Suite struct TaskRuleFolderTests {
    private func rule(folder: String?, branch: String = "feature/{project}/{taskId}",
                      match: String = "https://tasks.example.com/task/{projectId}/{taskId}") -> TaskRule {
        TaskRule(match: match, branch: branch, folder: folder)
    }

    @Test func perTaskFolders() {
        for folder in ["{repoParent}/{repo}-wt/{branch}", "{repoParent}/{project}-{id}", "/work/wt/{taskId}", "~/wt/{id}"] {
            #expect(!rule(folder: folder).folderIsSameForEveryTask, "\(folder)")
            #expect(rule(folder: folder).perTaskFolder == nil)
        }
        // Empty: the workbench location setting, a folder per branch.
        #expect(!rule(folder: nil).folderIsSameForEveryTask && !rule(folder: "  ").folderIsSameForEveryTask)
    }

    @Test func theSameFolderForEveryTaskAndItsFix() {
        // {project} is read from the task, not a capture: the same for every task of a project.
        let same = rule(folder: "{repoParent}/{project}")
        #expect(same.folderIsSameForEveryTask)
        #expect(same.perTaskFolderPart == "-{taskId}" && same.perTaskFolder == "{repoParent}/{project}-{taskId}")
        // A capture the branch does not use says nothing per task.
        #expect(rule(folder: "/work/{projectId}").folderIsSameForEveryTask)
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
