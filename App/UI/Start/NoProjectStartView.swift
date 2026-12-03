import SwiftUI
import AppKit
import ReviewGateCore

// MARK: §69 start without a folder — docs/PROTOCOL.md §69.4: the window with no project offers 1 New (a folder made from the
// first prompt), 2 Start from a task (§75.4: one step — `TaskRunSheet`; this window then shows the new work), 3 Open a folder (as Open
// Project) and — §74.4 — 4 Clone from Git (a pasted repository link cloned with the user's own git sign-in, then opened).
// 1 – 4 act at once, the arrows move the mark, ↩ takes it. The recent projects stay below (MainWindow).

/// The four cards of the window with no project, with their sheets.
struct NoProjectStartCards: View {
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @State private var mark: NoProjectChoice = .new
    @State private var showNew = false
    @State private var showTask = false
    @State private var showClone = false
    @FocusState private var focused: Bool

    private var openingReason: String? {
        store.openingProject.map { String(localized: "Opening \($0.lastPathComponent)…") }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            card(.new, symbol: "sparkles", title: "New Project", detail: "No folder yet — say what you want to make",
                 help: String(localized: "Makes a folder for it under \(AppSettings.newProjectParentForDisplay) as a git repository (1)"))
            card(.task, symbol: "checklist", title: "Start from a task", detail: "One step: the task's workbench, from the latest code",
                 help: String(localized: "A task link, key or number — its rule makes the branch or workbench from the latest code (2)"))
            card(.open, symbol: "folder.badge.plus", title: "Open a folder…", detail: "A project you already have",
                 help: String(localized: "Choose a project folder (3)"))
                .accessibilityIdentifier("Open Project…")
            card(.clone, symbol: "arrow.down.circle", title: "Clone from Git", detail: "Paste a repository link",
                 help: String(localized: "git clone with your own sign-in into \(AppSettings.newProjectParentForDisplay), then it opens (4)"))
        }
        .fixedSize(horizontal: false, vertical: true)   // every card as tall as the tallest
        .frame(maxWidth: 720)
        .disabled(store.openingProject != nil)
        .focusable()
        .focusEffectDisabled()
        .focused($focused)
        .task {
            focused = true
            try? await Task.sleep(for: .milliseconds(150))
            focused = true
        }
        .onKeyPress(characters: CharacterSet(charactersIn: "1234"), phases: .down) { press in
            guard let n = Int(press.characters), let choice = NoProjectChoice(rawValue: n) else { return .ignored }
            mark = choice
            perform(choice)
            return .handled
        }
        .onKeyPress(.leftArrow) { mark = mark.moved(-1); return .handled }
        .onKeyPress(.upArrow) { mark = mark.moved(-1); return .handled }
        .onKeyPress(.rightArrow) { mark = mark.moved(1); return .handled }
        .onKeyPress(.downArrow) { mark = mark.moved(1); return .handled }
        .onKeyPress(.return) { perform(mark); return .handled }
        .sheet(isPresented: $showNew, onDismiss: { focused = true }) { NewProjectSheet() }
        .sheet(isPresented: $showTask, onDismiss: { focused = true }) {
            // §75.4: the run ends with this window on the new work (no second task sheet).
            TaskRunSheet { outcome in
                switch outcome {
                case .done: break
                case let .switchTo(url), let .openWindow(url):
                    model.suppressNextStartScreen = true
                    ProjectOpener.open(url, store: store)
                }
            }
        }
        .sheet(isPresented: $showClone, onDismiss: { focused = true }) { CloneProjectSheet() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("No project start")
    }

    private func perform(_ choice: NoProjectChoice) {
        guard store.openingProject == nil else { return }
        switch choice {
        case .new: showNew = true
        case .task: showTask = true
        case .open: ProjectOpener.choose(store: store)
        case .clone: showClone = true
        }
    }

    private func card(_ choice: NoProjectChoice, symbol: String, title: LocalizedStringKey, detail: LocalizedStringKey, help: String) -> some View {
        let marked = mark == choice
        return Button {
            mark = choice
            perform(choice)
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Image(systemName: symbol).font(.title2).foregroundStyle(Color.accentColor)
                    Spacer()
                    Text(verbatim: "\(choice.rawValue)")
                        .font(.caption.monospaced().weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(.quaternary, in: RoundedRectangle(cornerRadius: 4))
                        .accessibilityHidden(true)
                }
                .frame(height: 24)   // the symbols differ in height: the titles stay on one line across the cards
                Text(title).font(.headline)
                Text(detail).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.leading)
            }
            .padding(14)
            .frame(maxWidth: .infinity, minHeight: 104, maxHeight: .infinity, alignment: .topLeading)
            .background(RoundedRectangle(cornerRadius: 10).fill(Color(nsColor: .controlBackgroundColor)))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(marked ? Color.accentColor : Color.secondary.opacity(0.25), lineWidth: marked ? 2 : 1))
            .contentShape(RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .help(openingReason ?? help)
        .accessibilityLabel(Text(title))
        .accessibilityHint(Text(detail))
        .accessibilityIdentifier("No project choice \(choice.rawValue)")
    }
}

/// 1 New: the first prompt, the folder name it gives (editable) and where it goes; Create makes, opens and fills the chat.
struct NewProjectSheet: View {
    /// The words already typed when it opens (the screenshot tour's; empty: none).
    var initialPrompt: String = ""

    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var prompt = ""
    @State private var name = ""
    @State private var nameTyped = false
    @State private var preview: ProjectNameReply?
    /// Why the engine gives no name (too old, the parent setting refused): shown on the path line and as Create's reason.
    @State private var unavailable: String?
    @State private var creating = false
    @State private var error: String?
    @FocusState private var promptFocused: Bool

    private var blocker: String? {
        if prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return String(localized: "Say what you want to make first") }
        if let unavailable { return unavailable }
        if preview == nil { return String(localized: "Working out the folder name…") }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("New project").font(.headline)
                Text("ReviewGate makes the folder and a git repository; your words go into the message box.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Text("What do you want to make?").font(.subheadline.weight(.semibold))
            TextEditor(text: $prompt)
                .font(.body)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 4).padding(.vertical, 4)   // the words off the border, as in the other text boxes
                .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 4))
                .frame(minHeight: 90, maxHeight: 180)
                .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Color.secondary.opacity(0.3)))
                .focused($promptFocused)
                .disabled(creating)
                .accessibilityLabel("What do you want to make?")
                .accessibilityIdentifier("New project prompt")
            Text("Folder name").font(.subheadline.weight(.semibold))
            TextField("Folder name", text: Binding(get: { name }, set: { name = $0; nameTyped = true }))
                .textFieldStyle(.roundedBorder)
                .font(.body.monospaced())
                .disabled(creating)
                .help("Follows what you type above until you edit it; a name already taken gets -2, -3")
                .accessibilityIdentifier("New project name")
            HStack(spacing: 6) {
                if unavailable != nil {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                } else {
                    Image(systemName: "folder").foregroundStyle(.secondary)
                }
                Text(unavailable ?? preview.map { String(localized: "Creates \($0.path)") } ?? String(localized: "Working out the folder name…"))
                    .font(.caption).foregroundStyle(.secondary)
                    .lineLimit(unavailable == nil ? 1 : 2).truncationMode(.middle)
                    .textSelection(.enabled)
                    .help(unavailable ?? preview?.path ?? "")
                    .accessibilityIdentifier("New project path")
                Spacer()
                SettingsJumpButton("Change…", to: "newProjectParent")
                    .controlSize(.small)
                    .disabled(creating)
                    .help(creating ? String(localized: "The project is being made") : String(localized: "Settings › General › Folder for new projects"))
                    .accessibilityIdentifier("New project parent")
            }
            if let error {
                Text(error).font(.caption).foregroundStyle(.red).textSelection(.enabled)
                    .accessibilityIdentifier("New project error")
            }
            HStack {
                Text("Goes into the message box — you send it").font(.caption).foregroundStyle(.secondary)
                Spacer()
                if creating { ProgressView().controlSize(.small) }
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .disabled(creating)
                    .help(creating ? String(localized: "The project is being made") : "")
                    .accessibilityIdentifier("New project cancel")
                Button("Create and Open") { create() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(creating || blocker != nil)
                    .help(blocker ?? String(localized: "Makes the folder, opens it and puts your words into the message box; nothing is sent until you press Return"))
                    .accessibilityIdentifier("New project create")
            }
        }
        .padding(20)
        .frame(width: 520)
        .onAppear {
            if prompt.isEmpty, !initialPrompt.isEmpty { prompt = initialPrompt }
            promptFocused = true
        }
        .task(id: nameTyped ? "name:\(name)" : "prompt:\(prompt)") { await refreshPreview() }
    }

    /// The name follows the prompt until edited; the engine says what it becomes and where (0.3 s after typing stops).
    private func refreshPreview() async {
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        let outcome = await store.newProjectName(text: nameTyped ? name : prompt)
        guard !Task.isCancelled else { return }
        switch outcome {
        case .ready(let reply):
            preview = reply
            unavailable = nil
            if !nameTyped { name = reply.name }
        case .unavailable(let why):
            preview = nil
            unavailable = why
        }
    }

    private func create() {
        guard blocker == nil, let preview else { return }
        creating = true
        error = nil
        model.suppressNextStartScreen = true   // §69.4: the new project opens into its chat, the prompt waiting there
        Task {
            defer { creating = false }
            let text = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
            if let why = await store.createProject(name: nameTyped ? name : preview.name, expected: URL(fileURLWithPath: preview.path), prompt: text) {
                model.suppressNextStartScreen = false
                error = why
                return
            }
            dismiss()
        }
    }
}

/// §69.4: the task the no-project window named, for the start screen of the project it opens.
struct PendingTaskStart: Equatable {
    let root: String
    let ref: String
}

/// §74.4 4 Clone from Git: a repository link (https, ssh, `owner/repo`), the folder it goes into (editable) and, when a recent
/// project already has the repository, "Open it instead" preselected. The clone runs with the user's own git sign-in; its
/// progress shows as a bar with the step, and Cancel stops it and removes the folder. Once cloned the project opens and its
/// start screen shows as after any open — or, from "Start from a task", the task sheet with the task.
struct CloneProjectSheet: View {
    /// The link already typed when it opens (the task sheet's repository, the screenshot tour's; empty: none).
    var initialURL: String = ""
    /// §74.4 from "Start from a task": the task its start screen opens with once the project is open (nil: none).
    var taskRef: String?
    /// After the project opened (the task sheet closes itself with it).
    var onOpened: (() -> Void)?
    /// The screenshot tour's fixed states: a clone on its way, a refusal.
    var shownProgress: ProjectCloneProgress?
    var shownError: String?

    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var urlText = ""
    @State private var branch = ""
    @State private var name = ""
    @State private var nameTyped = false
    @State private var preview: ProjectClonePreviewReply?
    /// Why the engine gives no preview (not a link, credentials in it, an engine before §74): the status line and Clone's reason.
    @State private var unavailable: String?
    @State private var reading = false
    @State private var openInstead = true
    @State private var cloning = false
    @State private var error: String?
    @State private var recent: [String] = []
    @FocusState private var urlFocused: Bool

    private var trimmedURL: String { urlText.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// The recent project that already has this repository (the first match).
    private var existing: String? { preview?.matches.first }
    private var opensExisting: Bool { existing != nil && openInstead }
    private var progress: ProjectCloneProgress? { shownProgress ?? store.cloneProgress }
    private var busy: Bool { cloning || shownProgress != nil }

    private var blocker: String? {
        if trimmedURL.isEmpty { return String(localized: "Paste a repository link first") }
        if let unavailable { return unavailable }
        if preview == nil { return String(localized: "Reading the link…") }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Clone from Git").font(.headline)
                Text("git clone runs with your own sign-in (keychain, SSH key, gh), then the project opens.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Text("Repository").font(.subheadline.weight(.semibold))
            TextField("Repository", text: $urlText, prompt: Text(verbatim: "https://github.com/acme/widgets.git · git@github.com:acme/widgets.git · acme/widgets"))
                .textFieldStyle(.roundedBorder)
                .font(.body.monospaced())
                .focused($urlFocused)
                .disabled(busy)
                .help("An https or SSH link, or owner/repo for GitHub — never a password or token")
                .accessibilityIdentifier("Clone project url")
            statusLine
            if let existing, let preview, !busy {
                alreadyCloned(existing, repo: preview.repo)
            }
            if !opensExisting {
                freshCloneFields
            }
            if busy {
                // Before git's first line: the bar at 0 with "Connecting…", never an empty sheet that looks stuck.
                progressSection(progress ?? ProjectCloneProgress(path: "", phase: .connecting, percent: 0))
            }
            if let message = shownError ?? error {
                HStack(alignment: .top, spacing: 8) {
                    Text(message).font(.caption).foregroundStyle(.red).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("Clone project error")
                    // Sweep 1.6: the next step besides retyping — the command it names, ready to paste into Terminal.
                    if let command = CloneProjectText.command(in: message) {
                        Button("Copy Command") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(command, forType: .string)
                        }
                        .controlSize(.small)
                        .help(String(localized: "Copies \(command) — paste it into Terminal, then try again"))
                        .accessibilityIdentifier("Clone project copy command")
                    }
                }
            }
            buttons
        }
        .padding(20)
        .frame(width: 540)
        .interactiveDismissDisabled(busy)
        .onAppear {
            recent = RecentProjects.entries().filter(\.exists).map(\.url.path)
            if urlText.isEmpty, !initialURL.isEmpty { urlText = initialURL }
            urlFocused = true
        }
        .task(id: "\(trimmedURL)|\(nameTyped ? name : "")") { await refreshPreview() }
    }

    private var statusLine: some View {
        HStack(spacing: 6) {
            if unavailable != nil {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                Text(unavailable ?? "")
            } else if reading {
                ProgressView().controlSize(.mini)
                Text("Reading the link…")
            } else if let preview {
                Image(systemName: "checkmark.circle").foregroundStyle(.secondary)
                Text(verbatim: ([preview.repo, preview.host].compactMap { $0 } + (preview.branch.map { [String(localized: "branch \($0)")] } ?? [])).joined(separator: " · "))
            }
        }
        .font(.caption).foregroundStyle(.secondary)
        .lineLimit(2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("Clone project status")
    }

    private func alreadyCloned(_ path: String, repo: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(String(localized: "You already have \(repo)"), systemImage: "checkmark.seal.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.green)
            Picker("", selection: $openInstead) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Open \(URL(fileURLWithPath: path).lastPathComponent)")
                    Text(verbatim: (path as NSString).abbreviatingWithTildeInPath).font(.caption).foregroundStyle(.secondary)
                }
                .tag(true)
                Text("Clone a fresh copy anyway").tag(false)
            }
            .pickerStyle(.radioGroup)
            .labelsHidden()
            .accessibilityIdentifier("Clone project already have")
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8).fill(Color.green.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.green.opacity(0.35)))
    }

    private var freshCloneFields: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Folder name").font(.subheadline.weight(.semibold))
                    TextField("Folder name", text: Binding(get: { name }, set: { name = $0; nameTyped = true }))
                        .textFieldStyle(.roundedBorder)
                        .font(.body.monospaced())
                        .disabled(busy)
                        .help("The repository's name until you edit it; a name already taken gets -2, -3")
                        .accessibilityIdentifier("Clone project name")
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text("Branch (optional)").font(.subheadline.weight(.semibold))
                    TextField("Branch (optional)", text: $branch, prompt: Text(preview?.branch ?? String(localized: "Default branch")))
                        .textFieldStyle(.roundedBorder)
                        .font(.body.monospaced())
                        .disabled(busy)
                        .help("Empty: the repository's default branch (or the one the link names)")
                        .accessibilityIdentifier("Clone project branch")
                }
                .frame(width: 180)
            }
            HStack(spacing: 6) {
                Image(systemName: "folder").foregroundStyle(.secondary)
                Text(preview.map { String(localized: "Clones into \($0.path)") } ?? String(localized: "Clones into \(AppSettings.newProjectParentForDisplay)"))
                    .font(.caption).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                    .textSelection(.enabled)
                    .help(preview?.path ?? "")
                    .accessibilityIdentifier("Clone project path")
                Spacer()
                SettingsJumpButton("Change…", to: "newProjectParent")
                    .controlSize(.small)
                    .disabled(busy)
                    .help(busy ? String(localized: "Cloning…") : String(localized: "Settings › General › Folder for new projects"))
                    .accessibilityIdentifier("Clone project parent")
            }
        }
    }

    private func progressSection(_ p: ProjectCloneProgress) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ProgressView(value: Double(p.percent), total: 100)
                .accessibilityLabel(Text("Clone progress"))
                .accessibilityValue(Text(verbatim: "\(p.percent)%"))
                .accessibilityIdentifier("Clone project progress")
            HStack {
                Text(CloneProjectText.phase(p.phase))
                if let detail = p.detail { Text(verbatim: "· \(detail)").monospacedDigit() }
                Spacer()
                Text(verbatim: "\(p.percent)%").monospacedDigit()
            }
            .font(.caption).foregroundStyle(.secondary)
        }
    }

    private var buttons: some View {
        HStack {
            if !busy {
                Text("Uses your git sign-in — nothing is pushed").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if busy {
                Button("Cancel", role: .cancel) { Task { await store.cancelClone() } }
                    .keyboardShortcut(.cancelAction)
                    .help("Stops git clone and removes the folder it was cloning into")
                    .accessibilityIdentifier("Clone project stop")
            } else {
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("Clone project cancel")
            }
            Button(opensExisting ? "Open" : "Clone and Open") { primary() }
                .keyboardShortcut(.defaultAction)
                .disabled(busy || blocker != nil)
                .help(busy ? String(localized: "Cloning…") : blocker ?? (opensExisting
                    ? String(localized: "Opens the project you already have")
                    : String(localized: "Clones the repository, then opens it")))
                .accessibilityIdentifier("Clone project clone")
        }
    }

    /// What the link clones (0.3 s after typing stops): the repository, the folder, the recent projects that have it.
    private func refreshPreview() async {
        guard !trimmedURL.isEmpty else {
            preview = nil
            unavailable = nil
            reading = false
            return
        }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        reading = true
        defer { reading = false }
        let outcome = await store.clonePreview(url: trimmedURL, name: nameTyped ? name : nil, paths: recent)
        guard !Task.isCancelled else { return }
        switch outcome {
        case .ready(let reply):
            if reply.matches.first != preview?.matches.first { openInstead = true }
            preview = reply
            unavailable = nil
            if !nameTyped { name = reply.name }
        case .unavailable(let why):
            preview = nil
            unavailable = why
        }
    }

    private func primary() {
        guard !busy, blocker == nil, let preview else { return }
        error = nil
        if opensExisting, let existing {
            let url = URL(fileURLWithPath: existing)
            if let taskRef { model.pendingTaskStart = PendingTaskStart(root: AppSettings.projectKey(url), ref: taskRef) }
            dismiss()
            onOpened?()
            ProjectOpener.open(url, store: store)
            return
        }
        cloning = true
        let expected = URL(fileURLWithPath: preview.path)
        if let taskRef { model.pendingTaskStart = PendingTaskStart(root: AppSettings.projectKey(expected), ref: taskRef) }
        let wanted = branch.trimmingCharacters(in: .whitespaces)
        Task {
            let outcome = await store.cloneProject(url: trimmedURL, name: nameTyped ? name : nil, branch: wanted.isEmpty ? nil : wanted, expected: expected)
            cloning = false
            switch outcome {
            case .opened:
                dismiss()
                onOpened?()
            case .cancelled:
                if taskRef != nil { model.pendingTaskStart = nil }
            case .failed(let why):
                if taskRef != nil { model.pendingTaskStart = nil }
                error = why
                await refreshPreview()   // the folder name may be taken now, or the link read again
            }
        }
    }
}
