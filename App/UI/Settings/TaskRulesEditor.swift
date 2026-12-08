import SwiftUI
import AppKit
import ReviewGateCore

// MARK: task-rules — docs/PROTOCOL.md §75.6: Settings › Tasks › 규칙. The rules in order (the first that matches wins):
// add, duplicate, delete, move up / down; the selected one in a form — name, link pattern (one per line, its problem
// inline), how the task is read, what the values mean, base project and branch, branch and folder names, where it starts,
// send at once, the first prompt — and "시험해 보기": a link in, matched or not, its captures and the branch / folder it
// makes. Saved as the user types (`AppSettings.setTaskRules`); Core `TaskRule…` decides everything shown.

struct TaskRulesSections: View {
    @Environment(AppState.self) private var store
    @State private var rules: [TaskRule] = []
    @State private var selectedId: String?
    @State private var tryText = ""
    @State private var recent: [URL] = []
    /// The rules editor's state for the screenshot tour (nil: the stored rules).
    var shownRules: [TaskRule]?
    var shownTry: String?

    private var selectedIndex: Int? { rules.firstIndex { $0.id == selectedId } }

    var body: some View {
        Section {
            if rules.isEmpty {
                Text("No rules yet — the default settings below start every task. Add one, or use Make a Rule… in Start from a task.")
                    .font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ForEach(rules) { rule in ruleRow(rule) }
            }
            listButtons
        } header: {
            Text("Rules")
        } footer: {
            Text("The first rule whose pattern matches a pasted task is used.")
                .font(.caption).foregroundStyle(.secondary)
        }
        .settingAnchor("taskRules")
        if let index = selectedIndex {
            ruleForm(index)
            trySection(rules[index])
        }
    }

    // MARK: The list

    private func ruleRow(_ rule: TaskRule) -> some View {
        let selected = rule.id == selectedId
        return Button {
            selectedId = rule.id
        } label: {
            HStack(spacing: 8) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(selected ? Color.accentColor : .secondary)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: rule.name.isEmpty ? String(localized: "Untitled rule") : rule.name).lineLimit(1)
                    Text(verbatim: rule.patterns.first ?? "").font(.caption.monospaced()).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.middle)
                }
                Spacer()
                if TaskRulePattern.problem(rule.match) != nil {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                        .help(TaskRulePattern.problem(rule.match)?.message ?? "")
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(rule.patterns.joined(separator: "\n"))
        .accessibilityIdentifier("Task rule \(rule.displayName)")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var listButtons: some View {
        let index = selectedIndex
        let none = String(localized: "Select a rule first")
        return HStack(spacing: 6) {
            Button {
                let rule = TaskRule(name: String(localized: "New rule"))
                rules.append(rule)
                selectedId = rule.id
            } label: { Label("Add Rule", systemImage: "plus") }
                .help(String(localized: "A new rule at the end of the list"))
                .accessibilityIdentifier("Task rule add")
            Button {
                guard let index else { return }
                var copy = rules[index]
                copy.id = UUID().uuidString
                copy.name = String(localized: "\(rules[index].displayName) copy")
                rules.insert(copy, at: index + 1)
                selectedId = copy.id
            } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
                .disabled(index == nil)
                .help(index == nil ? none : String(localized: "A copy of this rule right after it"))
                .accessibilityIdentifier("Task rule duplicate")
            Button(role: .destructive) {
                guard let index else { return }
                rules.remove(at: index)
                selectedId = rules.indices.contains(index) ? rules[index].id : rules.last?.id
            } label: { Label("Delete", systemImage: "trash") }
                .disabled(index == nil)
                .help(index == nil ? none : String(localized: "Deletes this rule"))
                .accessibilityIdentifier("Task rule delete")
            Spacer()
            Button {
                guard let index, index > 0 else { return }
                rules.swapAt(index, index - 1)
            } label: { Image(systemName: "arrow.up") }
                .disabled(index == nil || index == 0)
                .help(index == nil ? none : index == 0 ? String(localized: "Already the first rule") : String(localized: "Move up — tried earlier"))
                .accessibilityLabel(Text("Move Up"))
                .accessibilityIdentifier("Task rule up")
            Button {
                guard let index, index < rules.count - 1 else { return }
                rules.swapAt(index, index + 1)
            } label: { Image(systemName: "arrow.down") }
                .disabled(index == nil || index == rules.count - 1)
                .help(index == nil ? none : index == rules.count - 1 ? String(localized: "Already the last rule") : String(localized: "Move down — tried later"))
                .accessibilityLabel(Text("Move Down"))
                .accessibilityIdentifier("Task rule down")
        }
        .controlSize(.small)
        .onAppear(perform: load)
        .onChange(of: rules) { _, next in if shownRules == nil { AppSettings.setTaskRules(next) } }
        .onChange(of: TaskRuleInbox.shared.pendingPattern) { _, _ in takeInbox() }
    }

    private func load() {
        rules = shownRules ?? AppSettings.taskRules()
        recent = RecentProjects.entries().filter(\.exists).map(\.url)
        selectedId = selectedId ?? rules.first?.id
        if let shownTry { tryText = shownTry }
        takeInbox()
    }

    /// "규칙 만들기…" from the start sheet: a new rule with the pattern guessed from the pasted link, selected, tried on it.
    private func takeInbox() {
        guard let pattern = TaskRuleInbox.shared.take() else { return }
        let rule = TaskRule(name: String(localized: "New rule"), match: pattern)
        rules.append(rule)
        selectedId = rule.id
        tryText = ""
    }

    // MARK: The form

    private func binding<T>(_ index: Int, _ key: WritableKeyPath<TaskRule, T>) -> Binding<T> {
        Binding(get: { rules.indices.contains(index) ? rules[index][keyPath: key] : TaskRule()[keyPath: key] },
                set: { if rules.indices.contains(index) { rules[index][keyPath: key] = $0 } })
    }

    private func optional(_ index: Int, _ key: WritableKeyPath<TaskRule, String?>) -> Binding<String> {
        Binding(get: { rules.indices.contains(index) ? rules[index][keyPath: key] ?? "" : "" },
                set: { if rules.indices.contains(index) { rules[index][keyPath: key] = $0.isEmpty ? nil : $0 } })
    }

    @ViewBuilder
    private func ruleForm(_ index: Int) -> some View {
        let rule = rules[index]
        Section {
            TextField("Name", text: binding(index, \.name), prompt: Text(verbatim: "Tracker"))
                .help(String(localized: "What the start sheet shows when this rule matches"))
                .accessibilityIdentifier("Task rule name")
            VStack(alignment: .leading, spacing: 4) {
                Text("Link pattern")
                TextEditor(text: binding(index, \.match))
                    .font(.body.monospaced())
                    .frame(minHeight: 44, maxHeight: 90)
                    .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Color.secondary.opacity(0.3)))
                    .accessibilityLabel(Text("Link pattern"))
                    .accessibilityIdentifier("Task rule pattern")
                if let problem = TaskRulePattern.problem(rule.match) {
                    Label(problem.message, systemImage: "exclamationmark.triangle.fill")
                        .font(.caption).foregroundStyle(.orange)
                        .accessibilityIdentifier("Task rule pattern problem")
                } else {
                    Text("One per line. {name} is one part of the path, {name*} anything, * anything not kept.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .help(String(localized: "e.g. https://tasks.example.com/task/{projectId}/{taskId} — scheme and host in any case; a trailing /, ?query and #fragment are ignored"))
            Picker("Read the task", selection: binding(index, \.read)) {
                Text("Don't read").tag(TaskRuleRead.none)
                Text(verbatim: "GitHub").tag(TaskRuleRead.github)
                Text("MCP server").tag(TaskRuleRead.mcp)
            }
            .help(String(localized: "GitHub issues are read with gh; any other tracker by Claude through an MCP server — ReviewGate keeps no token"))
            .accessibilityIdentifier("Task rule read")
            if rule.read == .mcp { mcpRow(index) }
            hintsRows(index)
            basePicker(index)
            TextField(text: optional(index, \.base), prompt: Text("Remote default branch")) { Text("Base branch·rule").font(.body) }
                .font(.body.monospaced())
                .help(String(localized: "The branch the new one starts from, fetched first (develop); empty: the remote's default branch"))
                .accessibilityIdentifier("Task rule base branch")
            TextField(text: binding(index, \.branch), prompt: Text(verbatim: TaskRule.defaultBranch)) { Text("Branch name").font(.body) }
                .font(.body.monospaced())
                .help(String(localized: "Its values come from the pattern, the task's read or what you type when the task starts; {id} and {title} are known"))
                .accessibilityIdentifier("Task rule branch")
            // §82.4.7: the NEW folder each task gets — one with no per-task part would be the same folder for every task. Any
            // rule can start in a new folder from the task sheet (§82.4.1): the field and its warning are there for a branch
            // rule too.
            TextField(text: optional(index, \.folder), prompt: Text(verbatim: Self.folderPlaceholder)) { Text("New folder (per task)").font(.body) }
                .font(.body.monospaced())
                .help(String(localized: "The new folder made when a task starts in a new folder (a git worktree) — any rule can, from the task sheet. {repoParent} {repo} {branch} {id} and the values. Empty: the workbench location setting, named after the branch"))
                .accessibilityLabel(Text("New folder (per task)"))
                .accessibilityIdentifier("Task rule folder")
            if let fixed = rule.perTaskFolder {
                HStack(spacing: 6) {
                    Label("Every task gets the same folder", systemImage: "exclamationmark.triangle.fill")
                        .font(.caption).foregroundStyle(.orange)
                        .accessibilityIdentifier("Task rule folder warning")
                    Spacer(minLength: 4)
                    Button(String(localized: "Append \(rule.perTaskFolderPart)")) { rules[index].folder = fixed }
                        .controlSize(.small)
                        .help(String(localized: "Adds \(rule.perTaskFolderPart) so each task gets its own folder: \(fixed)"))
                        .accessibilityIdentifier("Task rule folder fix")
                }
            }
            Picker("Start in·rule", selection: binding(index, \.where)) {
                Text("Workbench").tag(TaskStartLocation.workbench)
                Text("A new branch in this window").tag(TaskStartLocation.branch)
            }
            .help(String(localized: "A workbench is its own folder, branch and window; a branch here switches this window. The task sheet can change it each time, and asks what to do with uncommitted changes."))
            .accessibilityIdentifier("Task rule where")
            Toggle("Send it when it starts", isOn: binding(index, \.autoSend))
                .help(String(localized: "On: the first prompt is sent once the chat opens, so Claude starts on the task. Off: it waits in the message box."))
                .accessibilityIdentifier("Task rule auto send")
            promptEditor(index)
        } header: {
            Text(verbatim: rule.displayName.isEmpty ? String(localized: "Untitled rule") : rule.displayName)
        }
    }

    /// §82.4.7: a folder per task, next to the project — only values the app knows without the task's read.
    private static let folderPlaceholder = "{repoParent}/{repo}-{id}"

    private func mcpRow(_ index: Int) -> some View {
        let names = store.taskMcpServerNames
        return HStack {
            TextField(text: optional(index, \.mcpServer), prompt: Text(verbatim: "tracker")) { Text("MCP server").font(.body) }
                .font(.body.monospaced())
                .accessibilityIdentifier("Task rule MCP server")
            Menu {
                ForEach(names, id: \.self) { name in Button(name) { rules[index].mcpServer = name } }
            } label: {
                Image(systemName: "chevron.up.chevron.down")
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .disabled(names.isEmpty)
            .help(names.isEmpty ? String(localized: "This project's session reported no MCP servers — type the server's name")
                  : String(localized: "The MCP server Claude reads the task with"))
            .accessibilityLabel(Text("Choose an MCP server"))
            .accessibilityIdentifier("Task rule MCP server menu")
        }
        .help(String(localized: "The MCP server Claude reads the task with"))
    }

    /// One row per variable the branch / folder use that the pattern does not capture.
    @ViewBuilder
    private func hintsRows(_ index: Int) -> some View {
        let names = rules[index].missingVariables
        if !names.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text("What the values mean")
                ForEach(names, id: \.self) { name in
                    HStack {
                        Text(verbatim: name).font(.callout.monospaced()).frame(width: 90, alignment: .leading)
                        TextField(name, text: Binding(get: { rules.indices.contains(index) ? rules[index].fieldHints[name] ?? "" : "" },
                                                      set: { if rules.indices.contains(index) { rules[index].fieldHints[name] = $0.isEmpty ? nil : $0 } }),
                                  prompt: Text("the task's project code"))
                            .textFieldStyle(.roundedBorder)
                            .accessibilityIdentifier("Task rule hint \(name)")
                    }
                }
            }
            .help(String(localized: "Told to Claude when it reads the task; without a read you type these when the task starts"))
        }
    }

    private func basePicker(_ index: Int) -> some View {
        let current = rules[index].project ?? ""
        return Picker("Base project", selection: optional(index, \.project)) {
            Text("Automatic").tag("")
            ForEach(recent, id: \.self) { url in Text(verbatim: url.lastPathComponent).tag(url.path) }
            if !current.isEmpty, !recent.contains(where: { $0.path == current }) {
                Text(verbatim: URL(fileURLWithPath: current).lastPathComponent).tag(current)
            }
        }
        .help(String(localized: "Automatic: the project whose remote is the task's, else the window's, else the most recent"))
        .accessibilityIdentifier("Task rule base project")
    }

    private func promptEditor(_ index: Int) -> some View {
        let builtIn = TaskPrompt.defaultTemplate
        let text = rules[index].prompt ?? builtIn
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("First prompt")
                Spacer()
                Button("Reset") { rules[index].prompt = nil }
                    .controlSize(.small)
                    .disabled(rules[index].prompt == nil)
                    .help(rules[index].prompt == nil ? String(localized: "This is the built-in template") : String(localized: "Back to the built-in template"))
                    .accessibilityIdentifier("Task rule prompt reset")
            }
            TextEditor(text: Binding(get: { text }, set: { rules[index].prompt = $0 == builtIn || $0.isEmpty ? nil : $0 }))
                .font(.body.monospaced())
                .frame(minHeight: 80, maxHeight: 140)
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Color.secondary.opacity(0.3)))
                .accessibilityLabel(Text("First prompt"))
                .accessibilityIdentifier("Task rule prompt")
        }
        .help(String(localized: "{summary} is what Claude read of the task; the rule's values, {id}, {title} and {url} work too"))
    }

    // MARK: Try it

    private func trySection(_ rule: TaskRule) -> some View {
        let captures = TaskRulePattern.match(rule.match, tryText)
        let repo = rule.project.flatMap { $0.isEmpty ? nil : $0 } ?? store.projectInfo?.root ?? recent.first?.path
        let values = TaskRuleValues(captures: captures ?? [:], id: TaskReference.parse(tryText)?.id ?? "", repoPath: repo)
        let branch = TaskRuleTemplate.branch(rule.branch, values: values.all)
        var folderValues = values.all
        folderValues["branch"] = branch
        let folder = rule.folder.map { TaskRuleTemplate.folder($0, values: folderValues) } ?? ""
        return Section("Try It") {
            TextField("Try It", text: $tryText, prompt: Text("Paste a task link or number"))
                .help(String(localized: "Nothing is started — this only shows what the rule makes of it"))
                .accessibilityIdentifier("Task rule try")
            if !tryText.trimmingCharacters(in: .whitespaces).isEmpty {
                if let captures {
                    Label("Matches", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                        .accessibilityIdentifier("Task rule try result")
                    if !captures.isEmpty {
                        Text(verbatim: captures.sorted { $0.key < $1.key }.map { "\($0.key) = \($0.value)" }.joined(separator: " · "))
                            .font(.callout.monospaced()).textSelection(.enabled)
                    }
                    LabeledContent("Branch") { Text(verbatim: branch).font(.callout.monospaced()).textSelection(.enabled) }
                    if rule.where == .workbench, !folder.isEmpty {
                        LabeledContent("Folder") {
                            Text(verbatim: (folder as NSString).abbreviatingWithTildeInPath).font(.callout.monospaced())
                                .lineLimit(1).truncationMode(.middle).textSelection(.enabled).help(folder)
                        }
                    }
                } else {
                    Label("Doesn't match", systemImage: "xmark.circle").foregroundStyle(.secondary)
                        .accessibilityIdentifier("Task rule try result")
                }
            }
        }
    }
}
