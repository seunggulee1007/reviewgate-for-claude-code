import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §82.4.1–2: how a task starts (preselected from the rule, the project's last choice, the settings; a
/// change remembered per project; only the current branch for a folder without git) and every generated value as a field —
/// the base branch, the branch name (git's rules inline) and the folder — the user's text never overwritten.
@Suite struct TaskStartModeTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "TaskStartModeTests.\(UUID().uuidString)")! }

    private let tracker = TaskRule(id: "t", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", read: .mcp,
                                   mcpServer: "tracker", base: "develop", branch: "feature/{project}/{taskId}",
                                   folder: "{repoParent}/{repo}-wt/{branch}", where: .workbench, prompt: "Do {title}")

    // MARK: How to start

    @Test func theThreeWays() {
        #expect(TaskStartMode.allCases == [.branch, .workbench, .current])
        #expect(TaskStartMode(.branch) == .branch && TaskStartMode(.workbench) == .workbench)
        #expect(TaskStartMode.branch.location == .branch && TaskStartMode.workbench.location == .workbench && TaskStartMode.current.location == nil)
        for mode in TaskStartMode.allCases {
            #expect(!mode.title.isEmpty && !mode.label.isEmpty && !mode.summary(base: "origin/develop", current: "main").isEmpty)
        }
        #expect(TaskStartMode.branch.label.contains(" · ") && !TaskStartMode.current.label.contains(" · "))
        #expect(TaskStartMode.branch.summary(base: "origin/develop", current: "main").contains("origin/develop"))
        #expect(TaskStartMode.branch.summary(base: nil, current: "main").contains("main"))
        #expect(TaskStartMode.current.summary(base: "origin/develop", current: "main").contains("main"))
        // A folder without git: only the current branch; not known yet: everything is offered.
        #expect(TaskStartMode.branch.unavailable(git: false) == TaskStartModeText.notGit)
        #expect(TaskStartMode.workbench.unavailable(git: false) != nil && TaskStartMode.current.unavailable(git: false) == nil)
        #expect(TaskStartMode.branch.unavailable(git: true) == nil && TaskStartMode.branch.unavailable(git: nil) == nil)
    }

    @Test func preselectedFromTheRuleThenTheLastChoiceThenTheSettings() throws {
        let ruled = try #require(TaskStartPlan.make(input: "https://tasks.example.com/task/12/34", rules: [tracker], settings: .default))
        #expect(ruled.preselectedMode(last: .current) == .workbench)   // the rule's `where` wins
        var branchRule = tracker
        branchRule.where = .branch
        #expect(try #require(TaskStartPlan.make(input: "https://tasks.example.com/task/12/34", rules: [branchRule], settings: .default))
            .preselectedMode(last: .workbench) == .branch)
        let fallback = try #require(TaskStartPlan.make(input: "ACME-7", rules: [], settings: TaskStartSettings(location: .workbench)))
        #expect(fallback.preselectedMode(last: .current) == .current)
        #expect(fallback.preselectedMode(last: nil) == .workbench)
    }

    @Test func theLastChoiceIsRememberedPerProject() {
        let d = defaults()
        #expect(AppSettings.taskStartMode(root: "/work/acme", defaults: d) == nil)
        AppSettings.setTaskStartMode(.current, root: "/work/acme", defaults: d)
        AppSettings.setTaskStartMode(.workbench, root: "/work/widgets/", defaults: d)
        #expect(AppSettings.taskStartMode(root: "/work/acme", defaults: d) == .current)
        #expect(AppSettings.taskStartMode(root: "/work/widgets", defaults: d) == .workbench)   // one project, however it is written
        #expect(AppSettings.taskStartMode(root: "/work/other", defaults: d) == nil)
        AppSettings.setTaskStartMode(.branch, root: nil, defaults: d)
        #expect(AppSettings.taskStartMode(root: nil, defaults: d) == nil)
        // The table as the spec says it: {projectKey: "branch" | "workbench" | "current"}.
        let data = try? #require(d.data(forKey: AppSettings.Key.projectTaskStartMode))
        let table = data.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }
        #expect(table == ["/work/acme": "current", "/work/widgets": "workbench"])
        // A value this version does not know is no choice.
        d.set(try? JSONEncoder().encode(["/work/acme": "elsewhere"]), forKey: AppSettings.Key.projectTaskStartMode)
        #expect(AppSettings.taskStartMode(root: "/work/acme", defaults: d) == nil)
    }

    // MARK: The fields

    @Test func branchNamesAsGitChecksThem() {
        for good in ["feature/acme/7", "fix/ACME-1-cart", "a.b", "release/v1.2", "{project}/7", "  trimmed  ", "한글"] {
            #expect(TaskBranchName.problem(good) == nil, "\(good)")
        }
        let bad: [(String, TaskBranchNameProblem)] = [
            ("", .empty), ("   ", .empty), ("my branch", .space), ("a\u{7}b", .control), ("a~b", .contains("~")), ("a^b", .contains("^")),
            ("a:b", .contains(":")), ("a?b", .contains("?")), ("a*b", .contains("*")), ("a[b", .contains("[")), ("a\\b", .contains("\\")),
            ("a..b", .contains("..")), ("a@{b", .contains("@{")), ("-x", .leadingDash), ("/x", .slash), ("x/", .slash), ("a//b", .slash),
            ("a/.b", .dotPart), (".a", .dotPart), ("a.lock/b", .lockPart), ("a.lock", .lockPart), ("a.", .trailingDot),
            ("@", .reserved("@")), ("HEAD", .reserved("HEAD")),
        ]
        for (name, problem) in bad { #expect(TaskBranchName.problem(name) == problem, "\(name)") }
        for problem in bad.map(\.1) { #expect(!problem.localizedDescription.isEmpty) }
        // "다른 이름 쓰기": the first free -2, -3 …
        #expect(TaskBranchName.free("feature/acme/7", taken: ["main", "feature/acme/7"]) == "feature/acme/7-2")
        #expect(TaskBranchName.free("feature/acme/7", taken: ["feature/acme/7", "feature/acme/7-2", "feature/acme/7-3"]) == "feature/acme/7-4")
        #expect(TaskBranchName.free(" x ", taken: []) == "x-2")
    }

    @Test func editedValuesWinAndAreNeverOverwritten() throws {
        var plan = try #require(TaskStartPlan.make(input: "https://tasks.example.com/task/12/34", rules: [tracker], settings: .default))
        var values = plan.values(task: nil, repoPath: "/work/acme")
        #expect(plan.missing(values) == ["project"])
        #expect(plan.branch(values) == "feature/{project}/34")
        // The user's branch wins (without the spaces around it); the rule's folder follows it; its values are not asked.
        plan.editedBranch = "  fix/cart-total "
        #expect(plan.branch(values) == "fix/cart-total" && plan.suggestedBranch(values) == "feature/{project}/34")
        #expect(plan.missing(values).isEmpty)
        #expect(plan.folder(values, branch: plan.branch(values)) == "/work/acme-wt/fix/cart-total")
        // A later value (the read) changes the suggestion, never the user's text.
        values.fields = ["project": "acme"]
        #expect(plan.branch(values) == "fix/cart-total" && plan.suggestedBranch(values) == "feature/acme/34")
        // An empty field is not the suggestion: it is a name to fix.
        plan.editedBranch = ""
        #expect(plan.branch(values) == "" && TaskBranchName.problem(plan.branch(values)) == .empty)
        plan.editedBranch = nil
        #expect(plan.branch(values) == "feature/acme/34")

        // The folder the user typed (or picked) wins over the rule's, `~` is home; the rule's values are not asked for it.
        var folderPlan = try #require(TaskStartPlan.make(input: "https://tasks.example.com/task/12/34", rules: [tracker], settings: .default))
        folderPlan.editedBranch = "fix/x"
        folderPlan.editedFolder = "/work/elsewhere/x"
        #expect(folderPlan.folder(values, branch: "fix/x") == "/work/elsewhere/x")
        #expect(folderPlan.ruleFolder(values, branch: "fix/x") == "/work/acme-wt/fix/x")
        folderPlan.editedFolder = "~/wt/x"
        #expect(folderPlan.folder(values, branch: "fix/x") == NSHomeDirectory() + "/wt/x")
        // An emptied field is the workbench location setting (its placeholder says so), never the rule's folder — whose
        // values are then not asked either.
        folderPlan.editedFolder = "  "
        #expect(folderPlan.folder(values, branch: "fix/x") == nil)
        folderPlan.editedFolder = nil
        #expect(folderPlan.folder(values, branch: "fix/x") == "/work/acme-wt/fix/x")

        // The base the user picked: fetched first when it is a remote branch, as it is when local.
        var basePlan = try #require(TaskStartPlan.make(input: "https://tasks.example.com/task/12/34", rules: [tracker], settings: .default))
        #expect(basePlan.from(remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"]) == ("origin/develop", true))
        basePlan.editedBase = "origin/release"
        #expect(basePlan.from(remoteDefault: "origin/main", remotes: ["origin/main", "origin/release"]) == ("origin/release", true))
        basePlan.editedBase = "develop"
        #expect(basePlan.from(remoteDefault: "origin/main", remotes: ["origin/main", "origin/develop"]) == ("develop", false))
    }

    @Test func theFieldsSuggestions() throws {
        let plan = try #require(TaskStartPlan.make(input: "https://tasks.example.com/task/12/34", rules: [tracker], settings: .default))
        let check = TaskStartCheckReply(path: "/work/acme", current: "main", branches: ["main", "develop"],
                                        remotes: ["origin/main", "origin/develop"], remoteDefault: "origin/main",
                                        folder: .init(path: "/work/acme-wt/feature/acme/34", state: .free))
        #expect(plan.suggestedBase(check: check) == "origin/develop")
        #expect(plan.suggestedBase(check: nil) == "develop")   // nothing listed yet: the rule's base as it is
        // Remote branches first, then local ones; the value shown is kept when neither lists it.
        #expect(TaskStartPlan.baseChoices(check: check, keep: ["origin/develop"]) == ["origin/main", "origin/develop", "main", "develop"])
        #expect(TaskStartPlan.baseChoices(check: check, keep: ["upstream/x", nil]) == ["upstream/x", "origin/main", "origin/develop", "main", "develop"])
        #expect(TaskStartPlan.baseChoices(check: nil, keep: ["develop"]) == ["develop"])
        #expect(TaskStartPlan.fetchesFirst("origin/develop", remotes: check.remotes) && !TaskStartPlan.fetchesFirst("develop", remotes: check.remotes))
        #expect(!TaskStartPlan.fetchesFirst(nil, remotes: check.remotes))
        // The folder: the rule's, else the check's (the workbench location's for the branch).
        let values = plan.values(task: nil, fields: ["project": "acme"], repoPath: "/work/acme")
        #expect(plan.suggestedFolder(values, branch: "feature/acme/34", check: check) == "/work/acme-wt/feature/acme/34")
        let fallback = try #require(TaskStartPlan.make(input: "ACME-7", rules: [], settings: .default))
        #expect(fallback.suggestedFolder(fallback.values(task: nil, repoPath: "/work/acme"), branch: "feature/ACME-7", check: check)
            == "/work/acme-wt/feature/acme/34")
        #expect(fallback.suggestedFolder(fallback.values(task: nil, repoPath: "/work/acme"), branch: "feature/ACME-7", check: nil) == nil)
        // "선택…": the folder picked plus the branch's last part.
        #expect(TaskStartPlan.folder(picked: URL(fileURLWithPath: "/work/wt"), branch: "feature/ACME-7") == "/work/wt/ACME-7")
        #expect(TaskStartPlan.folder(picked: URL(fileURLWithPath: "/work/wt"), branch: "") == "/work/wt")
    }
}
