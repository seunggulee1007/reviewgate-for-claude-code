import Foundation

// MARK: b-slash — docs/PROTOCOL.md §56.5: the terminal's built-in slash commands typed in a classic chat. The CLI runs in
// stream-json there, where its interactive built-ins (/model, /resume, /config …) do nothing visible — so the app answers
// them with its own screens, and a built-in it has no screen for is not sent: the notice offers a terminal chat. /clear,
// /compact, /btw and /mcp keep their own paths; prompt built-ins (/init, /review …) and the user's own commands go to Claude.

/// What a typed built-in does in a classic chat.
public enum SlashAppCommand: Equatable, Sendable {
    /// `/model` alone: the model picker; `/model <name>`: that model at once.
    case model(String)
    case resume, rewind, context, permissions, agents, memory, config, help, status, exit, rename
    /// §71.1 `/usage` (the terminal's `/cost` and `/stats` are its aliases): the usage sheet.
    case usage
    /// §71.2 `/todos`: Claude's to-do checklist over the box (as ⌃T). The CLI has no such command any more; the app keeps it.
    case todos
    /// §71.3 `/tasks` (the terminal's `/bashes` is its alias): the background work — shells, monitors, agents — with stop.
    case tasks
    /// §72.1 `/hooks`: the hooks in effect, read-only, with Open in Editor.
    case hooks
    /// §72.2 `/output-style [style]`: "" opens the style sheet; a name switches to it at once (any case, as the terminal's).
    case outputStyle(String)
    /// §72.3 `/plugin [subcommand]` (the terminal's `/plugins` and `/marketplace` too): the plugin sheet, as `PluginRequest.parse` reads it.
    case plugin(String)
    /// §72.3 `/reload-plugins [--force]`: the session's plugins again, with the terminal's summary.
    case reloadPlugins(force: Bool)
    /// §67.1 `/add-dir <path>`: the directory joins the chat (`add_dir`); `/add-dir` alone (an empty path) opens the folder picker.
    case addDir(String)
    /// §70.3 `/export [file]`: written to that file, or (no file) the export sheet — copy or save.
    case export(String)
    /// `/plan [description]`: plan mode, as the mode picker switches to it; with a description, that is sent once it is on.
    case plan(String)
    /// `/plan open`: the plan that waits for an answer, at full size (the terminal opens its plan file).
    case openPlan
    /// `/diff`: the review's diff pane, opened when it is collapsed (never closed).
    case diff
    /// `/skills`: the applied extensions, as `/memory` — they list the session's skills and commands.
    case skills
    /// §70.3 `/copy [N]`: Claude's Nth-latest answer to the clipboard (the argument as typed: "" is the latest).
    case copy(String)
    /// A built-in of the terminal's screen the app has none for (`/hooks`, `/vim` …): never sent.
    case terminalOnly(String)

    /// The app's commands, as the palette lists them (each the terminal's name).
    public static let names = ["add-dir", "agents", "config", "context", "copy", "diff", "exit", "export", "help", "hooks", "memory", "model",
                               "output-style", "permissions", "plan", "plugin", "reload-plugins", "rename", "resume", "rewind", "skills", "status", "tasks",
                               "todos", "usage"]

    /// The terminal's other names for them.
    static let aliases: [String: String] = [
        "continue": "resume", "quit": "exit", "settings": "config", "checkpoint": "rewind", "undo": "rewind", "allowed-tools": "permissions",
        "cost": "usage", "stats": "usage",   // §71.1: the commands reference — "`/cost` and `/stats` are aliases"
        "bashes": "tasks",   // §71.3: "`/tasks` … Also available as `/bashes`"
        "plugins": "plugin", "marketplace": "plugin",   // §72.3: "`/plugins` and `/marketplace` are aliases for `/plugin`"
    ]

    /// The terminal's built-ins that only its own screen has (CLI 2.x; its other names for them are listed too, the card says
    /// what was typed) — the app has nothing to show for them, and the CLI does not run them in stream-json.
    public static let terminalOnly: Set<String> = earlierTerminalOnly.union(laterTerminalOnly)

    private static let earlierTerminalOnly: Set<String> = [
        "bug", "changelog", "doctor", "extra-usage", "feedback", "ide", "install-github-app", "install-slack-app",
        "keybindings", "login", "logout", "migrate-installer", "privacy-settings", "release-notes", "sandbox", "statusline",
        "terminal-setup", "theme", "upgrade", "vim",
    ]

    /// Added with `/plan`, `/diff`, `/skills` and `/undo` (CLI 2.1.347).
    private static let laterTerminalOnly: Set<String> = [
        "access", "android", "app", "artifacts", "autofix-pr", "background", "bg", "branch", "cd", "checkup", "chrome",
        "design-login", "desktop", "fork", "ios", "list-agents", "mobile", "passes", "peers", "powerup", "radio",
        "rate-limit-options", "rc", "remote-control", "remote-env", "restart", "scroll-speed", "setup-bedrock", "setup-vertex",
        "share", "stickers", "subtask", "tags", "teleport", "tp", "tui", "update", "voice", "web-setup", "workflows",
    ]

    /// The app's names a command of the user's takes by its alias too, as it does a terminal-only one: a plugin's
    /// `acme:plan` (alias `plan`) ran by its short name before the app answered these (§36.5).
    static let yieldToAliases: Set<String> = ["plan", "diff", "skills", "undo"]

    /// The names a command of unknown source (`isForeign`) takes from the app: the ones that went to the CLI until the app
    /// answered them. Over the others it stays the app's, as before — it may be the CLI's own with its mark missing, and
    /// `/model` must not stop opening the picker for that.
    static let yieldToForeign: Set<String> = yieldToAliases.union(laterTerminalOnly)

    /// A command of the user, a project, a plugin or an MCP server has the alias `typed`, and the CLI lists none of that very
    /// name (which it would run first).
    static func isUsersAlias(_ typed: String, entries: [SlashCommandEntry]) -> Bool {
        !entries.contains { $0.name.lowercased() == typed } && entries.contains { $0.isUsersOwn(over: typed) && $0.aliases.contains { $0.lowercased() == typed } }
    }

    /// `text` (one line, `/name [args]` — `/plan`'s description may have more) as the app's command; nil when it goes to Claude as before — another command, a
    /// message, or a command of the same name that is the user's own (theirs wins: a project's `/status` keeps working). Over a
    /// terminal-only name and `yieldToAliases` their command's alias wins too (`/update` for `acme:update`): the CLI here runs
    /// it, as it has no other.
    public static func parse(_ text: String, entries: [SlashCommandEntry]) -> SlashAppCommand? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("/") else { return nil }
        let token = trimmed.dropFirst().prefix { !$0.isWhitespace }
        guard !token.isEmpty else { return nil }
        let typed = String(token).lowercased()
        if entries.first(where: { $0.name.lowercased() == typed })?.isUsersOwn(over: typed) == true { return nil }
        let name = aliases[typed] ?? typed
        if yieldToAliases.contains(typed) || terminalOnly.contains(name), isUsersAlias(typed, entries: entries) { return nil }
        guard name == "plan" || !trimmed.contains(where: \.isNewline) else { return nil }
        let argument = trimmed.dropFirst(1 + token.count).trimmingCharacters(in: .whitespacesAndNewlines)
        switch name {
        case "model": return .model(argument)
        case "resume": return .resume
        case "rewind": return .rewind
        case "context": return .context
        case "usage": return .usage   // §71.1
        case "todos": return .todos   // §71.2
        case "tasks": return .tasks   // §71.3
        case "hooks": return .hooks   // §72.1
        case "output-style": return .outputStyle(argument)   // §72.2
        case "plugin": return .plugin(typed == "marketplace" ? ("marketplace " + argument).trimmingCharacters(in: .whitespaces) : argument)   // §72.3
        case "reload-plugins": return .reloadPlugins(force: ["--force", "force"].contains(argument.lowercased()))
        case "permissions": return .permissions
        case "plan": return argument.lowercased() == "open" ? .openPlan : .plan(argument)
        case "diff": return .diff
        case "skills": return .skills
        case "agents": return .agents
        case "memory": return .memory
        case "config": return .config
        case "help": return .help
        case "status": return .status
        case "exit": return .exit
        case "rename": return .rename
        case "add-dir": return .addDir(argument)   // §67.1
        case "export": return .export(argument)   // §70.3
        case "copy": return .copy(argument)
        default:
            return terminalOnly.contains(name) ? .terminalOnly(name) : nil
        }
    }

    /// The palette's line for one of `names`; nil for any other name.
    public static func description(_ name: String) -> String? {
        switch name {
        case "add-dir": AddDirText.description   // §67.1
        case "copy": ChatExportText.copyDescription   // §70.3
        case "export": ChatExportText.exportDescription
        case "agents": String(localized: "Show the agent panel", bundle: .module)
        case "config": String(localized: "Open Settings", bundle: .module)
        case "context": String(localized: "Show how full the context is — and compact it", bundle: .module)
        case "diff": String(localized: "Show the diff pane with this chat's changes", bundle: .module)
        case "exit": String(localized: "Close this chat tab — it stays in the chat history", bundle: .module)
        case "help": String(localized: "Show the keyboard shortcuts", bundle: .module)
        case "hooks": HooksText.description   // §72.1
        case "output-style": OutputStyleText.description   // §72.2
        case "plugin", "plugins", "marketplace": PluginText.description   // §72.3
        case "reload-plugins": PluginText.reloadDescription
        case "memory": String(localized: "Show CLAUDE.md and the memory files Claude reads", bundle: .module)
        case "model": String(localized: "Choose the model — or type one: /model sonnet", bundle: .module)
        case "permissions": String(localized: "Open Settings › permissions", bundle: .module)
        case "plan": String(localized: "Switch to plan mode — or type what to plan: /plan add a login page", bundle: .module)
        case "rename": String(localized: "Rename this chat", bundle: .module)
        case "resume": String(localized: "Open the chat history to resume an earlier chat", bundle: .module)
        case "rewind": String(localized: "Rewind to before your last message", bundle: .module)
        case "skills": String(localized: "Show the skills and commands Claude can use here", bundle: .module)
        case "status": String(localized: "Show the model, effort, session and MCP servers", bundle: .module)
        case "todos": TodoText.description   // §71.2
        case "tasks", "bashes": BackgroundText.tasksDescription   // §71.3
        case "usage", "cost", "stats": UsageText.description   // §71.1 (the terminal lists its aliases too)
        default: nil
        }
    }

    /// The palette's argument hint for one of `names`.
    public static func argumentHint(_ name: String) -> String {
        switch name {
        case "model": "[model]"
        case "add-dir": AddDirText.argumentHint
        case "copy": "[N]"   // §70.3
        case "export": "[file]"
        case "output-style": OutputStyleText.argumentHint   // §72.2
        case "plan": "[open|description]"
        case "plugin": PluginText.argumentHint   // §72.3
        case "reload-plugins": "[--force]"
        default: ""
        }
    }

    /// The palette's line for a built-in only the terminal has.
    public static func terminalOnlyDescription(_ original: String) -> String {
        let note = String(localized: "Terminal chats only", bundle: .module)
        return original.isEmpty ? note : "\(note) — \(original)"
    }

    /// The notice for a built-in only the terminal has.
    public static var terminalOnlyNotice: String {
        String(localized: "This command works in a terminal chat", bundle: .module)
    }

    /// `/plan <description>` during a turn: the switch waits for its end (§39.5), so nothing was sent.
    public static var planWaitsNotice: String {
        String(localized: "Plan mode starts when this turn ends — send this again then", bundle: .module)
    }

    /// `/plan <description>` while the session starts (or files are put back): no turn's end is near.
    public static var planStartingNotice: String {
        String(localized: "Plan mode starts once the session is ready — send this again then", bundle: .module)
    }

    /// `/plan` without a session.
    public static var planNoSessionNotice: String {
        String(localized: "The permission mode can be picked once the session has started", bundle: .module)
    }

    /// `/plan <description>` in a plan-mode turn that cannot take it: images, its changes being collected, a plan just answered.
    public static var planTurnNotice: String {
        String(localized: "The running turn can't take this — send it again when the turn ends", bundle: .module)
    }

    /// `/plan open` with no plan waiting in the chat shown.
    public static var noPlanNotice: String {
        String(localized: "There is no plan to open in this chat", bundle: .module)
    }

    /// Another chat or another mode was picked before the engine answered.
    public static var planChangedNotice: String {
        String(localized: "The chat or its mode changed before plan mode was on — nothing was sent", bundle: .module)
    }

    /// `/plan <description>` with another chat shown read-only: the mode is the running chat's.
    public static var planViewingNotice: String {
        String(localized: "Go back to the running chat to plan this there", bundle: .module)
    }
}

private extension SlashCommandEntry {
    /// A command of the user, a project, a plugin or an MCP server (not the CLI's own) — or, over one of `yieldToForeign`, of
    /// unknown source.
    func isUsersOwn(over typed: String) -> Bool {
        if isForeign, SlashAppCommand.yieldToForeign.contains(typed) { return true }
        return switch group {
        case .mine, .project, .plugin, .mcp: true
        case .builtin, .other, .recent, .matches: false
        }
    }
}
