import SwiftUI
import ReviewGateCore

// MARK: b-slash — docs/PROTOCOL.md §56.5: the terminal's built-ins typed in a classic chat open the app's own screens
// (`SlashAppCommand`): /model the HUD's model picker (or sets the model), /resume the chat history, /rewind the rewind sheet
// of the last message, /context the HUD's popover, /usage (/cost, /stats) the usage sheet (§71.1), /permissions and /config Settings, /agents the agent panel,
// /memory and /skills the applied extensions (CLAUDE.md and memory, the skills), /help the keyboard shortcuts, /status a card over the box, /rename
// the tab's rename, /exit closes the chat tab (it stays in the history — ⌘⇧T brings it back). A built-in only the terminal
// has is never sent: the card offers "Continue as Terminal Chat". §67.1: /add-dir <path> adds a directory to the chat
// (`add_dir`), /add-dir alone opens the folder picker first. /plan [description] picks plan mode, then sends the description; /diff shows the diff pane. §70.3: /export [file] and /copy [N] (ComposerExport.swift).

/// A HUD popover a typed built-in opens (the HUD's chip shows it).
enum HUDPopoverRequest: Equatable { case model, context }

/// What the card over the box shows.
enum SlashCard: Equatable {
    case terminalOnly(String)
    case status
}

/// A typed built-in for `ComposerSlashHooks` to run with the window's actions.
/// §72.3: the plugin sheet's request, one per `/plugin` typed.
struct PluginSheetItem: Identifiable {
    let id = UUID()
    let request: PluginRequest
}

/// The applied extensions, opened at a section (`/skills`) or the top (`/memory`).
struct ExtensionsSheetItem: Identifiable {
    let id = UUID()
    let section: String?
}

struct SlashRequest: Equatable {
    let id = UUID()
    let command: SlashAppCommand
    /// What was typed (§67.1: a refused /add-dir gives it back).
    var draft = ""
    /// `/plan`: what was taken from the box with it — the text, and with a description its mentions and images.
    var taken: TakenDraft?
}

extension ComposerModel {
    /// §56.5: the draft is a built-in the app answers (or one only a terminal chat has — kept in the box, never sent); false
    /// for anything else, which goes to Claude as before.
    func takeSlashCommand(_ store: AppState) -> Bool {
        guard store.canUseSlashPalette, !store.isTerminalChat,
              let command = SlashAppCommand.parse(draft, entries: store.slashEntries) else { return false }
        closePalette()
        clearNotices()
        let typed = draft
        var taken: TakenDraft?
        if case let .plan(description) = command {
            let goes = !description.isEmpty
            taken = store.takenDraft(ChatDraft(text: typed, mentions: goes ? mentions : [], images: goes ? images : []), chat: draftChatId)
            if goes { _ = takeInputs(history: store.promptHistory) }
        }
        if case .terminalOnly = command {} else {
            store.recordSlashUse(inPrompt: draft)
            draft = ""
        }
        slashRequest = SlashRequest(command: command, draft: typed, taken: taken)
        inputFocused = true
        return true
    }
}

/// The card over the box: a built-in only the terminal has, or `/status`.
struct ComposerSlashSlot: View {
    @Environment(AppState.self) private var store
    let composer: ComposerModel

    var body: some View {
        if let card = composer.slashCard {
            HStack(alignment: .top, spacing: 8) {
                switch card {
                case let .terminalOnly(name): terminalOnly(name)
                case .status: status
                }
                Spacer(minLength: 4)
                Button { composer.slashCard = nil } label: { Image(systemName: "xmark").font(.caption2.weight(.semibold)) }
                    .buttonStyle(.icon)
                    .help("Close")
                    .accessibilityLabel(Text("Close"))
            }
            .font(.caption)
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
            .transition(.opacity)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("Composer slash card")
        }
    }

    // MARK: A built-in only the terminal has

    private func terminalOnly(_ name: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "terminal").foregroundStyle(.secondary)
            Text(verbatim: "/\(name) — \(SlashAppCommand.terminalOnlyNotice)")
            continueButton
        }
    }

    /// The chat on screen goes on in a terminal chat; a chat with nothing to continue opens a new terminal chat.
    @ViewBuilder
    private var continueButton: some View {
        let meta = store.shownChatId.flatMap { id in store.sessions.first { $0.id == id } }
        let blocker = meta.map { store.continueAsTerminalBlocker($0) } ?? nil
        if let meta, blocker != ContinueTerminalText.refusal("nothing_to_continue") {
            Button("Continue as Terminal Chat") {
                composer.slashCard = nil
                Task { await store.continueAsTerminalChat(id: meta.id) }
            }
            .controlSize(.small)
            .disabled(blocker != nil)
            .help(blocker ?? String(localized: "This chat's conversation goes on in a terminal chat, where every / command works"))
            .accessibilityIdentifier("Slash continue as terminal chat")
        } else {
            Button("New Terminal Chat") {
                composer.slashCard = nil
                Task { await store.newTerminalChat() }
            }
            .controlSize(.small)
            .disabled(store.newChatBlocker != nil)
            .help(store.newChatBlocker ?? String(localized: "Opens a terminal chat, where every / command works"))
            .accessibilityIdentifier("Slash new terminal chat")
        }
    }

    // MARK: /status

    private var status: some View {
        let chat = store.currentSessionId.flatMap { id in store.sessions.first { $0.id == id } }
        let servers = store.mcp.loaded ? store.mcp.servers.count : (store.capabilities?.mcpServers.count ?? 0)
        let attention = store.mcp.attentionServers.count
        return Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 3) {
            row("Model", store.autoModelChipText ?? store.modelChipText)
            row("Effort", store.effort?.displayName ?? String(localized: "Default"))
            row("Mode", store.permissionMode.displayName)
            if let style = store.outputStyle { row("Output style", OutputStyleText.displayName(style)) }   // §72.2
            row("Chat", chat.map(\.displayTitle) ?? String(localized: "New chat"))
            if let id = store.currentSessionId { row("Session", String(id.prefix(8))) }
            row("MCP", attention > 0 ? String(localized: "\(servers) servers · \(attention) need attention")
                                     : String(localized: "\(servers) servers"))
        }
        .textSelection(.enabled)
    }

    private func row(_ label: LocalizedStringKey, _ value: String) -> some View {
        GridRow {
            Text(label).foregroundStyle(.secondary)
            Text(verbatim: value).lineLimit(1).truncationMode(.middle)
        }
    }
}

/// Runs a typed built-in with the window's actions (`composer.slashRequest`), and the sheets it opens.
struct ComposerSlashHooks: ViewModifier {
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Environment(\.openSettings) private var openSettings
    @Environment(\.openWindow) private var openWindow
    let composer: ComposerModel
    @State private var rewind: TurnCheckpoint?
    @State private var extensionsItem: ExtensionsSheetItem?
    @State private var exportItem: ChatExportItem?   // §70.3
    @State private var showUsage = false   // §71.1
    @State private var showTasks = false   // §71.3
    @State private var showHooks = false   // §72.1
    @State private var showOutputStyle = false   // §72.2
    @State private var pluginRequest: PluginSheetItem?   // §72.3

    func body(content: Content) -> some View {
        content
            .onChange(of: composer.slashRequest) { _, request in
                guard let request else { return }
                composer.slashRequest = nil
                run(request)
            }
            .onChange(of: store.draftChatId) { _, _ in composer.slashCard = nil }   // the card was the other chat's
            .sheet(item: $rewind) { RewindSheet(checkpoint: $0) }
            .sheet(item: $extensionsItem) { ExtensionsSheet(section: $0.section) }
            .sheet(item: $exportItem) { item in
                ChatExportSheet(item: item, done: { composer.infoNotice = $0 }, failed: { composer.notice = $0 })
            }
            .sheet(isPresented: $showUsage) { UsageSheet() }
            .sheet(isPresented: $showTasks) { BackgroundTasksSheet() }
            .sheet(isPresented: $showHooks) { HooksSheet() }
            .sheet(item: $pluginRequest) { item in
                PluginsSheet(request: item.request) { text, warning in if warning { composer.notice = text } else { composer.infoNotice = text } }
            }
            .sheet(isPresented: $showOutputStyle) {
                OutputStyleSheet { text, warning in if warning { composer.notice = text } else { composer.infoNotice = text } }
            }
    }

    private func run(_ request: SlashRequest) {
        composer.slashCard = nil
        switch request.command {
        case let .model(name):
            if name.isEmpty { popover(.model) } else { setModel(name) }
        case .resume: model.showChatHistoryTick += 1
        case .rewind:
            if let last = store.sessionInfo.checkpoints.max(by: { $0.turn < $1.turn }) {
                rewind = last
            } else {
                composer.notice = String(localized: "Nothing to rewind yet — no message has a rewind point")
            }
        case .context: popover(.context)
        case .usage: showUsage = true   // §71.1 (/cost and /stats too)
        case .todos: composer.showTodos(store: store)   // §71.2
        case .tasks: showTasks = true   // §71.3 (/bashes too)
        case .hooks: showHooks = true   // §72.1
        case let .plugin(argument):   // §72.3: the sheet on the tab the subcommand names (an action asks there first)
            pluginRequest = PluginSheetItem(request: PluginRequest.parse(argument))
        case let .reloadPlugins(force):
            reloadPlugins(force: force)
        case let .outputStyle(name):   // §72.2: a name switches at once, as the terminal's
            if name.isEmpty { showOutputStyle = true } else { setOutputStyle(name, typed: request.draft) }
        case .permissions: settings(.general)   // the permissions are in General
        case .config: settings(.general)
        case let .plan(description): if let taken = request.taken { plan(description, taken: taken) }
        case .openPlan:
            if store.pendingPlan != nil, store.viewingChat == nil { model.showPlanTick += 1 } else { composer.notice = SlashAppCommand.noPlanNotice }
        case .diff: model.showReviewTick += 1
        case .agents: model.showAgentPanelTick += 1
        case .memory: extensionsItem = ExtensionsSheetItem(section: nil)
        case .skills: extensionsItem = ExtensionsSheetItem(section: "skills")
        case .help: SpaceDiagnostics.note("open-window", "slash-help"); openWindow(id: keyboardShortcutsWindowID)
        case .status: composer.slashCard = .status
        case .rename: model.renameChatTick += 1
        case .exit: closeTab()
        case let .terminalOnly(name): composer.slashCard = .terminalOnly(name)
        case let .addDir(path):   // §67.1
            if path.isEmpty { composer.pickAddDir(store: store) } else { composer.addDir(path, typed: request.draft, store: store) }
        case .export where store.viewingChat != nil, .copy where store.viewingChat != nil:   // §70.3: not the chat shown read-only
            composer.notice = ChatExportText.viewingBlocker
            if composer.draft.isEmpty { composer.draft = request.draft }
        case let .export(file):
            if file.isEmpty { composer.openExport(store: store) { exportItem = ChatExportItem(export: $0) } }
            else { composer.export(to: file, typed: request.draft, store: store) }
        case let .copy(argument):
            composer.copyResponse(argument, typed: request.draft, store: store)
        }
    }

    private func popover(_ request: HUDPopoverRequest) {
        model.hudPopover = request
        model.hudPopoverTick += 1
    }

    private func settings(_ tab: SettingsView.Tab) {
        UserDefaults.standard.set(tab.rawValue, forKey: SettingsView.tabKey)
        openSettings()
    }

    /// `/plan [description]` (Core `runPlanCommand`): plan mode, then the description — or why not, with what was taken from the
    /// box back in it.
    private func plan(_ description: String, taken: TakenDraft) {
        Task {
            switch await store.runPlanCommand(description, taken: taken) {
            case .done: break
            case .sent: model.chatTranscript.follow = true
            case let .kept(why):
                composer.notice = why
                let box = ChatDraft(text: composer.draft, mentions: composer.mentions, images: composer.images)
                guard let filled = store.giveBack(taken, to: box, of: composer.draftChatId) else { return }
                composer.draft = filled.text
                composer.mentions = filled.mentions
                composer.images = filled.images
            }
        }
    }

    /// `/model <name>`: a model of the list by its value or name, else the name as typed (the CLI's aliases: opus, sonnet …).
    private func setModel(_ name: String) {
        let option = store.availableModels.first {
            $0.value.caseInsensitiveCompare(name) == .orderedSame || $0.displayName.caseInsensitiveCompare(name) == .orderedSame
        }
        if store.modelMode == .auto { AutoModelSettings.apply(.manual, from: store) }   // a model is a manual pick, as in the picker
        Task {
            if let refusal = await store.setModel(option?.value ?? name) { composer.notice = refusal }
        }
    }

    /// §72.3 `/reload-plugins [--force]`: the terminal's summary (or why it was held) in the line under the box.
    private func reloadPlugins(force: Bool) {
        if let blocker = store.reloadPluginsBlocker {
            composer.notice = blocker
            return
        }
        Task {
            do {
                let r = try await store.reloadPlugins(force: force)
                if r.held { composer.notice = PluginText.reloaded(r) } else { composer.infoNotice = PluginText.reloaded(r) }
            } catch {
                composer.notice = (error as? EngineClientError)?.userMessage ?? error.localizedDescription
            }
        }
    }

    /// §72.2 `/output-style <name>`: the CLI switches it from the next message; a refusal gives the draft back.
    private func setOutputStyle(_ name: String, typed: String) {
        Task {
            do {
                let reply = try await store.setOutputStyle(name)
                composer.infoNotice = OutputStyleText.switched(reply.current ?? name)
            } catch {
                composer.notice = (error as? EngineClientError)?.userMessage ?? error.localizedDescription
                if composer.draft.isEmpty { composer.draft = typed }
            }
        }
    }

    /// `/exit`: as Chat › Close Chat Tab (⌘⇧W) — the chat stays in the history.
    private func closeTab() {
        guard let id = store.shownChatId, store.canCloseTab(id: id) else {
            composer.notice = store.chatSwitchBlocker ?? String(localized: "This tab can't be closed — it is the only chat tab")
            return
        }
        Task { if await store.closeChatTab(id: id) { ClosedChatTabs.remember(id, in: model) } }
    }
}
