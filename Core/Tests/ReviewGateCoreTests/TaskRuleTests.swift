import Foundation
import Testing
@testable import ReviewGateCore

/// docs/PROTOCOL.md §75.1 / §75.8: task rules — the shared test vectors (the Windows `taskRules.test.ts` has the same cases),
/// the variables, the cleaning, the storage and the rule picked.
@Suite struct TaskRuleTests {
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "TaskRuleTests.\(UUID().uuidString)")! }

    // MARK: §75.8 shared vectors

    @Test func theSharedPatternVectors() {
        let tracker = "https://tasks.example.com/task/{projectId}/{taskId}"
        #expect(TaskRulePattern.match(tracker, "https://tasks.example.com/task/123/456") == ["projectId": "123", "taskId": "456"])
        #expect(TaskRulePattern.match(tracker, "https://TASKS.example.com/task/123/456/?x=1#c") == ["projectId": "123", "taskId": "456"])
        #expect(TaskRulePattern.match(tracker, "see https://tasks.example.com/task/1/2 please") == ["projectId": "1", "taskId": "2"])
        #expect(TaskRulePattern.match(tracker, "https://tasks.example.com/project/1/2") == nil)
        #expect(TaskRulePattern.match("#{project}/{number}", "#acme/7") == ["project": "acme", "number": "7"])
        #expect(TaskRulePattern.match("{project}-{number}", "ACME-123") == ["project": "ACME", "number": "123"])
        #expect(TaskRulePattern.match("https://*.example.com/t/{id*}", "https://a.example.com/t/x/y") == ["id": "x/y"])
        #expect(TaskRulePattern.match("https://github.com/{owner}/{repo}/issues/{n}", "https://github.com/acme/web/issues/9")
            == ["owner": "acme", "repo": "web", "n": "9"])
    }

    @Test func theSharedRenderingVectors() {
        #expect(TaskRuleTemplate.branch("feature/{project}/{number}", values: ["project": "acme web", "number": "7"]) == "feature/acme-web/7")
        #expect(TaskRuleTemplate.branch("feature/{project}/{number}", values: ["project": "../x", "number": "7"]) == "feature/x/7")
        let values = TaskRuleValues(repoPath: "/work/acme").all.merging(["branch": "feature/acme/7"]) { a, _ in a }
        #expect(TaskRuleTemplate.folder("{repoParent}/{repo}-wt/{branch}", values: values) == "/work/acme-wt/feature/acme/7")
        #expect(TaskRuleVariables.missing(branch: "feature/{project}/{number}", folder: "",
                                          captures: TaskRulePattern.captureNames("https://tasks.example.com/task/{projectId}/{taskId}")) == ["project", "number"])
    }

    // MARK: Patterns

    @Test func patternDetails() {
        // Host case-insensitive, path exact.
        #expect(TaskRulePattern.match("https://tasks.example.com/Task/{n}", "https://tasks.example.com/task/1") == nil)
        // A pattern that names the query keeps it.
        #expect(TaskRulePattern.match("https://x.example.com/view?id={n}", "https://x.example.com/view?id=42") == ["n": "42"])
        // Several patterns, one per line: the first that matches.
        #expect(TaskRulePattern.match("{project}-{number}\n#{n}", "#5") == ["n": "5"])
        // `*` captures nothing; `{name}` stops at `/`.
        #expect(TaskRulePattern.match("https://h.example.com/*/{n}", "https://h.example.com/a/b/c") == ["n": "c"])
        #expect(TaskRulePattern.match("https://h.example.com/{a}/{b}", "https://h.example.com/a/b/c") == nil)
        // A sentence: its first link, the punctuation after it dropped.
        #expect(TaskRulePattern.input("look at https://h.example.com/t/9). thanks") == "https://h.example.com/t/9")
        #expect(TaskRulePattern.input("  ACME-12  ") == "ACME-12")
        // Underscores in names (ICU's named groups would refuse them).
        #expect(TaskRulePattern.match("{project_id}-{task_no}", "AB-9") == ["project_id": "AB", "task_no": "9"])
        #expect(TaskRulePattern.captureNames("https://h/{a}/{b*}\n{c}-{a}") == ["a", "b", "c"])
    }

    @Test func badPatternsSayWhy() {
        #expect(TaskRulePattern.problem("") == .empty)
        #expect(TaskRulePattern.problem("https://h/{a") == .unclosedBrace)
        #expect(TaskRulePattern.problem("https://h/a}") == .unclosedBrace)
        #expect(TaskRulePattern.problem("https://h/{1a}") == .badName("1a"))
        #expect(TaskRulePattern.problem("https://h/{a b}") == .badName("a b"))
        #expect(TaskRulePattern.problem("{a}/{a}") == .duplicate("a"))
        #expect(TaskRulePattern.problem("https://h/{a}\n{b}-{c}") == nil)
        for problem in [TaskRulePatternProblem.empty, .unclosedBrace, .badName("x"), .duplicate("x")] { #expect(!problem.message.isEmpty) }
        // A bad line never matches anything.
        #expect(TaskRulePattern.match("{a", "{a") == nil)
    }

    @Test func aGuessedPatternFromALink() {
        #expect(TaskRulePattern.guess(from: "https://Tasks.Example.com/task/123/456?x=1#c") == "https://tasks.example.com/task/{p1}/{p2}")
        #expect(TaskRulePattern.guess(from: "ACME-123") == "{project}-{number}")
        #expect(TaskRulePattern.guess(from: "see https://h.example.com/browse/9 now") == "https://h.example.com/browse/{p1}")
    }

    // MARK: Variables and rendering

    @Test func variablesAndValues() {
        #expect(TaskRuleVariables.names(in: "feature/{project}/{number}-{project}") == ["project", "number"])
        // Built-ins and captures are never asked; the folder's are.
        #expect(TaskRuleVariables.missing(branch: "feature/{id}-{title}", folder: "{repoParent}/{team}/{branch}", captures: []) == ["team"])
        #expect(TaskRuleVariables.unknown(["a", "b", "c"], in: ["a": "1", "b": " "]) == ["b", "c"])
        let values = TaskRuleValues(captures: ["project": "acme"], fields: ["project": "ignored", "number": "7"], id: "7", title: "Fix it",
                                    url: "https://h/7", repoPath: "/work/acme", summary: "s").all
        #expect(values["project"] == "acme" && values["number"] == "7" && values["repo"] == "acme" && values["repoParent"] == "/work"
            && values["id"] == "7" && values["title"] == "Fix it" && values["url"] == "https://h/7" && values["summary"] == nil)
    }

    @Test func cleaningAndUnknownValues() {
        #expect(TaskRuleTemplate.clean("  -lead..ing  space ") == "lead.ing-space")
        #expect(TaskRuleTemplate.clean("x/../y.lock") == "x/y")
        #expect(TaskRuleTemplate.clean("한글") == "")
        #expect(TaskRuleTemplate.clean("a:b*c?\"<d>|e\\f") == "abcdef")
        // Unknown values show as their names (the sheet's preview) and Start waits.
        let preview = TaskRuleTemplate.branch("feature/{project}/{number}", values: ["number": "7"])
        #expect(preview == "feature/{project}/7" && TaskRuleTemplate.hasUnknown(preview))
        #expect(!TaskRuleTemplate.hasUnknown("feature/acme/7"))
        // A relative folder sits next to the base project; `~` is home.
        let values = TaskRuleValues(captures: ["n": "7"], repoPath: "/work/acme").all
        #expect(TaskRuleTemplate.folder("wt/{repo}-{n}", values: values) == "/work/wt/acme-7")
        #expect(TaskRuleTemplate.folder("~/wt/{n}", values: values, home: "/Users/dev") == "/Users/dev/wt/7")
        #expect(TaskRuleTemplate.folder("", values: values) == "")
    }

    // MARK: Picking and storage

    @Test func theFirstMatchingRuleWins() {
        let a = TaskRule(id: "a", name: "Tracker", match: "https://tasks.example.com/task/{projectId}/{taskId}", branch: "feature/{projectId}/{taskId}")
        let b = TaskRule(id: "b", name: "Any", match: "https://*", branch: "feature/{id}")
        let rules = [a, b]
        #expect(TaskRules.pick(rules, input: "https://tasks.example.com/task/1/2")?.rule.id == "a")
        #expect(TaskRules.pick(rules, input: "https://other.example.com/x")?.rule.id == "b")
        #expect(TaskRules.pick(rules, input: "ACME-1") == nil)
        #expect(a.missingVariables.isEmpty)
        #expect(TaskRule(match: "{p}-{n}", branch: "f/{project}/{n}").missingVariables == ["project"])
    }

    @Test func storedLenientlyRuleByRule() throws {
        let d = defaults()
        #expect(AppSettings.taskRules(defaults: d).isEmpty)
        let raw = #"""
        [{"id":"r1","name":"사내 트래커","match":"https://tasks.example.com/task/{projectId}/{taskId}","read":"mcp","mcpServer":"tracker",
          "fieldHints":{"project":"the task's project code"},"project":"/work/acme","base":"develop","branch":"feature/{project}/{taskId}",
          "folder":"","where":"branch","autoSend":false,"prompt":"Do {title}\n{summary}"},
         {"name":"no pattern","branch":"x"},
         {"match":"{a}-{b}","branch":"f/{a}","read":"weird","where":42,"autoSend":"yes"},
         17]
        """#
        d.set(Data(raw.utf8), forKey: AppSettings.Key.taskRules)
        let rules = AppSettings.taskRules(defaults: d)
        #expect(rules.count == 2)
        #expect(rules[0].id == "r1" && rules[0].read == .mcp && rules[0].mcpServer == "tracker" && rules[0].fieldHints["project"] != nil
            && rules[0].where == .branch && rules[0].autoSend == false && rules[0].base == "develop" && rules[0].prompt == "Do {title}\n{summary}")
        // Bad fields take their defaults; a missing id gets one.
        #expect(rules[1].read == .none && rules[1].where == .workbench && rules[1].autoSend && !rules[1].id.isEmpty)
        AppSettings.setTaskRules(rules, defaults: d)
        #expect(AppSettings.taskRules(defaults: d) == rules)
        // The JSON both clients read: the field names of §75.1.
        let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(rules[0])) as? [String: Any])
        #expect(json["where"] as? String == "branch" && json["autoSend"] as? Bool == false && json["match"] != nil && json["read"] as? String == "mcp")
        // A new rule sends its first prompt and starts in a workbench.
        #expect(TaskRule().autoSend && TaskRule().where == .workbench)
    }
}
