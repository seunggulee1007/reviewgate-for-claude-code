import Foundation
import Testing
@testable import ReviewGateCore

/// b-slash: the terminal's built-ins typed in a classic chat (docs/PROTOCOL.md §56.5) — what each does, the user's own
/// command of the same name winning, the built-ins only a terminal chat has, and the palette's lines.
@Suite @MainActor struct SlashAppCommandsTests {
    private func caps(_ commands: [SlashCommandInfo]) -> SessionCapabilities {
        var caps = SessionCapabilities(slashCommands: [], skills: [], plugins: [], mcpServers: [])
        caps.commands = commands
        caps.state = .ready
        return caps
    }

    @Test func eachAppCommandParses() {
        let expected: [String: SlashAppCommand] = [
            "/model": .model(""), "/resume": .resume, "/rewind": .rewind, "/context": .context, "/usage": .usage, "/todos": .todos, "/tasks": .tasks,
            "/permissions": .permissions, "/plan": .plan(""), "/diff": .diff, "/skills": .skills, "/agents": .agents, "/memory": .memory, "/config": .config, "/help": .help,
            "/status": .status, "/exit": .exit, "/rename": .rename, "/add-dir": .addDir(""), "/export": .export(""), "/copy": .copy(""),
            "/hooks": .hooks, "/output-style": .outputStyle(""), "/plugin": .plugin(""), "/reload-plugins": .reloadPlugins(force: false),   // §72
        ]
        for (text, command) in expected { #expect(SlashAppCommand.parse(text, entries: []) == command, "\(text)") }
        #expect(Set(SlashAppCommand.names) == Set(expected.keys.map { String($0.dropFirst()) }))
    }

    @Test func modelTakesItsArgument() {
        #expect(SlashAppCommand.parse("/model sonnet", entries: []) == .model("sonnet"))
        #expect(SlashAppCommand.parse("  /model   opus  ", entries: []) == .model("opus"))
        #expect(SlashAppCommand.parse("/MODEL", entries: []) == .model(""))
    }

    /// `/plan [description]`: its description may have more than one line; a project's own /plan still wins.
    @Test func planTakesItsDescription() {
        #expect(SlashAppCommand.parse("/plan add a login page ", entries: []) == .plan("add a login page"))
        #expect(SlashAppCommand.parse("/plan add a login page\n- with tests", entries: []) == .plan("add a login page\n- with tests"))
        #expect(SlashAppCommand.parse("/plan\nadd a login page", entries: []) == .plan("add a login page"))
        #expect(SlashAppCommand.parse("/planner", entries: []) == nil)
        #expect(SlashAppCommand.parse("/plan it", entries: [SlashCommandEntry(name: "plan", group: .project)]) == nil)
        #expect(SlashAppCommand.parse("/plan open", entries: []) == .openPlan)   // the terminal's "open the plan", not a description
        #expect(SlashAppCommand.parse("/plan open the settings file", entries: []) == .plan("open the settings file"))
        #expect(SlashAppCommand.argumentHint("plan") == "[open|description]")
    }

    @Test func terminalAliasesMapToTheSameCommand() {
        #expect(SlashAppCommand.parse("/quit", entries: []) == .exit)
        #expect(SlashAppCommand.parse("/continue", entries: []) == .resume)
        #expect(SlashAppCommand.parse("/settings", entries: []) == .config)
        #expect(SlashAppCommand.parse("/checkpoint", entries: []) == .rewind)
        #expect(SlashAppCommand.parse("/undo", entries: []) == .rewind)
        #expect(SlashAppCommand.parse("/allowed-tools", entries: []) == .permissions)
        #expect(SlashAppCommand.parse("/cost", entries: []) == .usage)   // §71.1
        #expect(SlashAppCommand.parse("/stats", entries: []) == .usage)
        #expect(SlashAppCommand.description("cost") == UsageText.description)
        #expect(SlashAppCommand.parse("/bashes", entries: []) == .tasks)   // §71.3
    }

    @Test func terminalOnlyBuiltinsAreNotSent() {
        #expect(SlashAppCommand.parse("/doctor", entries: []) == .terminalOnly("doctor"))
        #expect(SlashAppCommand.parse("/vim", entries: []) == .terminalOnly("vim"))
        #expect(!SlashAppCommand.terminalOnly.contains("hooks"))   // §72.1: the app's own now
        #expect(!SlashAppCommand.terminalOnly.contains("add-dir"))   // §67.1: the app's own now
        #expect(!SlashAppCommand.terminalOnly.contains("export"))   // §70.3
        for name in ["usage", "stats", "todos", "tasks", "bashes"] { #expect(!SlashAppCommand.terminalOnly.contains(name), "\(name)") }   // §71.1
    }

    /// The terminal's screens the stream-json CLI does not list (2.1.347), their other names too: the card, never Claude.
    @Test func theTerminalsOwnScreensAndTheirOtherNamesAreNotSent() {
        for name in ["access", "artifacts", "autofix-pr", "background", "bg", "branch", "cd", "checkup", "chrome", "design-login", "desktop",
                     "app", "fork", "list-agents", "peers", "mobile", "ios", "android", "passes", "powerup", "radio", "rate-limit-options",
                     "remote-control", "rc", "remote-env", "restart", "update", "scroll-speed", "setup-bedrock", "setup-vertex", "share",
                     "stickers", "subtask", "tags", "teleport", "tp", "tui", "voice", "web-setup", "workflows"] {
            #expect(SlashAppCommand.parse("/\(name)", entries: []) == .terminalOnly(name), "\(name)")
            #expect(SlashAppCommand.parse("/\(name) arg", entries: []) == .terminalOnly(name), "\(name)")
        }
    }

    /// Skills, prompts and what the CLI runs in stream-json keep going to Claude; `/new` and `/reset` are `/clear` (the engine's, §41.1).
    @Test func skillsPromptsAndWorkingCommandsStillGoToClaude() {
        for name in ["eval-builder", "review", "ship", "steward", "slides", "whiteboard", "motion", "schedule", "artifact-capabilities",
                     "artifact-diagramming", "claude-in-chrome", "stop", "pr-comments", "ultraplan", "effort", "fast", "color", "goal", "focus",
                     "recap", "advisor", "autocompact", "usage-credits", "reload-skills", "clear", "new", "reset"] {
            #expect(SlashAppCommand.parse("/\(name)", entries: []) == nil, "\(name)")
        }
    }

    /// §67.1: `/add-dir <path>` keeps the path as typed (case, spaces, quotes — the engine resolves them).
    @Test func addDirTakesItsPath() {
        #expect(SlashAppCommand.parse("/add-dir ../other", entries: []) == .addDir("../other"))
        #expect(SlashAppCommand.parse("  /add-dir   ~/Work/Shared Lib  ", entries: []) == .addDir("~/Work/Shared Lib"))
        #expect(SlashAppCommand.parse(#"/ADD-DIR "/work/acme lib""#, entries: []) == .addDir(#""/work/acme lib""#))
        #expect(SlashAppCommand.parse("/add-dir", entries: []) == .addDir(""))
        #expect(SlashAppCommand.parse("/add-dirx", entries: []) == nil)
        #expect(SlashAppCommand.parse("/add-dir a\nb", entries: []) == nil)
        #expect(SlashAppCommand.parse("/add-dir ../x", entries: [SlashCommandEntry(name: "add-dir", group: .project)]) == nil)
        let entries = SlashCommandCatalog.entries(caps([SlashCommandInfo(name: "add-dir", description: "Add a new working directory", source: .builtin)]),
                                                  offersAppCommands: true)
        let entry = entries.first { $0.name == "add-dir" }
        #expect(entry?.description == AddDirText.description)
        #expect(entry?.argumentHint == "[path]")
        #expect(entry?.group == .builtin)
    }

    @Test func everythingElseGoesToClaudeAsBefore() {
        for text in ["/clear", "/compact focus", "/btw what?", "/mcp", "/init", "/review", "/security-review", "/my-skill arg",
                     "hello /model", "/", "/model\nsecond line", "/modelx", "plain text"] {
            #expect(SlashAppCommand.parse(text, entries: []) == nil, "\(text)")
        }
    }

    @Test func theUsersOwnCommandOfTheSameNameWins() {
        let own = [SlashCommandEntry(name: "status", group: .project), SlashCommandEntry(name: "hooks", group: .mine),
                   SlashCommandEntry(name: "model", group: .plugin("acme")), SlashCommandEntry(name: "help", group: .builtin)]
        #expect(SlashAppCommand.parse("/status", entries: own) == nil)
        #expect(SlashAppCommand.parse("/hooks", entries: own) == nil)
        #expect(SlashAppCommand.parse("/model", entries: own) == nil)
        #expect(SlashAppCommand.parse("/help", entries: own) == .help)   // the CLI's own built-in: the app's
    }

    /// Short names like /app, /update and /share are likely people's own: by name, or as a plugin command's alias.
    @Test func theUsersOwnCommandWinsOverATerminalOnlyName() {
        for group in [SlashCommandGroup.mine, .project, .plugin("acme"), .mcp("acme")] {
            #expect(SlashAppCommand.parse("/app start", entries: [SlashCommandEntry(name: "app", group: group)]) == nil, "\(group)")
        }
        let plugin = [SlashCommandEntry(name: "acme:update", aliases: ["update"], group: .plugin("acme")),
                      SlashCommandEntry(name: "acme:help", aliases: ["help"], group: .plugin("acme"))]
        #expect(SlashAppCommand.parse("/update", entries: plugin) == nil)
        #expect(SlashAppCommand.parse("/share", entries: plugin) == .terminalOnly("share"))
        #expect(SlashAppCommand.parse("/help", entries: plugin) == .help)   // as in the terminal: a built-in's name before an alias
        #expect(SlashAppCommand.parse("/app", entries: [SlashCommandEntry(name: "app", group: .builtin)]) == .terminalOnly("app"))
    }

    /// A plugin's skill is listed as `acme:plan` with the alias `plan` (§36.5): typed by its short name it is still the plugin's.
    @Test func aPluginsAliasWinsOverPlanDiffSkillsAndUndo() {
        let names = ["plan", "diff", "skills", "undo"]
        let session = caps(names.map { SlashCommandInfo(name: "acme:\($0)", description: "acme's", source: .plugin, plugin: "acme", aliases: [$0]) })
        let entries = SlashCommandCatalog.entries(session, offersAppCommands: true)
        for name in names {
            #expect(SlashAppCommand.parse("/\(name)", entries: entries) == nil, "\(name)")
            #expect(SlashAppCommand.parse("/\(name) the login", entries: entries) == nil, "\(name)")
            #expect(!entries.contains { $0.name == name }, "\(name)")   // the palette lists the plugin's alone
        }
        #expect(SlashAppCommand.parse("/rewind", entries: entries) == .rewind)   // only the name the plugin took
        let listed = session.commands + [SlashCommandInfo(name: "plan", description: "Enable plan mode", source: .builtin)]
        #expect(SlashAppCommand.parse("/plan", entries: SlashCommandCatalog.entries(caps(listed), offersAppCommands: true)) == .plan(""))   // the CLI's own name goes first
        let none = SlashCommandCatalog.entries(caps([]), offersAppCommands: true)
        #expect(names.map { SlashAppCommand.parse("/\($0)", entries: none) } == [.plan(""), .diff, .skills, .rewind])
    }

    /// A managed policy's skill has no mark the engine knows (source `unknown`, §36.5): it takes the names the app answers
    /// only now. An older one stays the app's: the CLI's own `/model` could lose its mark.
    @Test func aCommandOfUnknownSourceTakesOnlyTheNewNames() {
        let names = ["plan", "diff", "skills", "undo", "update", "app"]
        let older = ["model", "config", "status", "doctor", "vim"]
        let session = caps((names + older).map { SlashCommandInfo(name: $0, description: "acme's (managed)", source: .unknown) })
        let entries = SlashCommandCatalog.entries(session, offersAppCommands: true)
        for name in names {
            #expect(SlashAppCommand.parse("/\(name)", entries: entries) == nil, "\(name)")
            #expect(entries.first { $0.name == name }?.description == "acme's (managed)", "\(name)")
        }
        #expect(older.map { SlashAppCommand.parse("/\($0)", entries: entries) }
                == [.model(""), .config, .status, .terminalOnly("doctor"), .terminalOnly("vim")])
        #expect(entries.first { $0.name == "model" }?.description == SlashAppCommand.description("model"))
        // a bare name (an engine before §36 sends names only) may be the CLI's own: the app's, as before
        #expect(SlashAppCommand.parse("/status", entries: [SlashCommandEntry(name: "status")]) == .status)
    }

    @Test func paletteListsTheAppCommandsInAClassicChat() {
        let session = caps([SlashCommandInfo(name: "model", description: "Set the AI model", source: .builtin),
                            SlashCommandInfo(name: "doctor", description: "Diagnose the installation", source: .builtin),
                            SlashCommandInfo(name: "status", description: "Project status", source: .project)])
        let entries = SlashCommandCatalog.entries(session, offersAppCommands: true)
        let byName = Dictionary(entries.map { ($0.name, $0) }, uniquingKeysWith: { a, _ in a })
        for name in SlashAppCommand.names where name != "status" {
            #expect(byName[name]?.group == .builtin, "\(name)")
            #expect(byName[name]?.description == SlashAppCommand.description(name), "\(name)")
        }
        #expect(byName["model"]?.argumentHint == "[model]")
        #expect(byName["exit"]?.aliases == ["quit"])
        #expect(byName["status"]?.group == .project)   // the project's own, untouched
        #expect(byName["status"]?.description == "Project status")
        #expect(byName["doctor"]?.description == SlashAppCommand.terminalOnlyDescription("Diagnose the installation"))
        #expect(byName["hooks"]?.description == HooksText.description)   // §72.1
        #expect(entries.map(\.name) == entries.map(\.name).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending })
    }

    @Test func paletteLeavesThemOutWhenNotOffered() {
        let entries = SlashCommandCatalog.entries(caps([SlashCommandInfo(name: "hooks", description: "Manage hooks", source: .builtin)]))
        #expect(!entries.contains { $0.name == "model" })
        #expect(entries.first { $0.name == "hooks" }?.description == "Manage hooks")
    }

    @Test func typedAliasFindsTheCommandInThePalette() {
        let entries = SlashCommandCatalog.entries(caps([]), offersAppCommands: true)
        let shown = SlashCommandCatalog.flatten(SlashCommandCatalog.sections(entries: entries, query: "quit", recents: []))
        #expect(shown.first?.name == "exit")
    }
}
