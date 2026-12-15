// b-slash: the terminal's built-ins typed in a classic chat (docs/PROTOCOL.md §56.5) — what each does, the user's own
// command of the same name winning, the built-ins only a terminal chat has, and the palette's lines. As Core
// SlashAppCommandsTests on the Mac.
import { beforeAll, describe, expect, it } from "vitest";
import type { SessionCapabilities } from "@reviewgate/engine";
import { initI18n } from "./i18n";
import { APP_COMMAND_NAMES, appCommandDescription, appCommandHint, parseSlashAppCommand, TERMINAL_ONLY, terminalOnlyDescription, type SlashAppCommand } from "./slashAppCommands";
import { flattenSections, slashEntries, slashSections, type SlashEntry } from "./slashCommands";

beforeAll(() => initI18n("en", "darwin"));

const caps = (commands: SessionCapabilities["commands"]): SessionCapabilities =>
  ({ slashCommands: [], skills: [], plugins: [], mcpServers: [], commands, state: "ready" }) as unknown as SessionCapabilities;

describe("parseSlashAppCommand", () => {
  it("parses each app command", () => {
    const expected: Record<string, SlashAppCommand> = {
      "/model": { kind: "model", name: "" }, "/resume": { kind: "resume" }, "/rewind": { kind: "rewind" }, "/context": { kind: "context" },
      "/usage": { kind: "usage" }, "/todos": { kind: "todos" }, "/tasks": { kind: "tasks" }, "/permissions": { kind: "permissions" }, "/plan": { kind: "plan", description: "" }, "/diff": { kind: "diff" }, "/skills": { kind: "skills" }, "/agents": { kind: "agents" }, "/memory": { kind: "memory" },
      "/config": { kind: "config" }, "/help": { kind: "help" }, "/status": { kind: "status" }, "/exit": { kind: "exit" }, "/rename": { kind: "rename" },
      "/add-dir": { kind: "addDir", path: "" }, "/export": { kind: "export", file: "" }, "/copy": { kind: "copy", arg: "" },
      "/hooks": { kind: "hooks" }, "/output-style": { kind: "outputStyle", name: "" }, "/plugin": { kind: "plugin", arg: "" }, "/reload-plugins": { kind: "reloadPlugins", force: false }, // §72
    };
    for (const [text, cmd] of Object.entries(expected)) expect(parseSlashAppCommand(text, []), text).toEqual(cmd);
    expect(new Set(APP_COMMAND_NAMES)).toEqual(new Set(Object.keys(expected).map((k) => k.slice(1))));
  });

  it("gives /model its argument", () => {
    expect(parseSlashAppCommand("/model sonnet", [])).toEqual({ kind: "model", name: "sonnet" });
    expect(parseSlashAppCommand("  /model   opus  ", [])).toEqual({ kind: "model", name: "opus" });
    expect(parseSlashAppCommand("/MODEL", [])).toEqual({ kind: "model", name: "" });
  });

  it("gives /plan its description, of more than one line too; a project's own /plan still wins", () => {
    expect(parseSlashAppCommand("/plan add a login page ", [])).toEqual({ kind: "plan", description: "add a login page" });
    expect(parseSlashAppCommand("/plan add a login page\n- with tests", [])).toEqual({ kind: "plan", description: "add a login page\n- with tests" });
    expect(parseSlashAppCommand("/plan\nadd a login page", [])).toEqual({ kind: "plan", description: "add a login page" });
    expect(parseSlashAppCommand("/planner", [])).toBeNull();
    expect(parseSlashAppCommand("/plan it", [{ name: "plan", description: "", argumentHint: "", isSkill: false, aliases: [], group: { kind: "project" } }])).toBeNull();
    expect(parseSlashAppCommand("/plan open", [])).toEqual({ kind: "openPlan" }); // the terminal's "open the plan", not a description
    expect(parseSlashAppCommand("/plan open the settings file", [])).toEqual({ kind: "plan", description: "open the settings file" });
    expect(appCommandHint("plan")).toBe("[open|description]");
  });

  it("maps the terminal's other names", () => {
    expect(parseSlashAppCommand("/quit", [])).toEqual({ kind: "exit" });
    expect(parseSlashAppCommand("/continue", [])).toEqual({ kind: "resume" });
    expect(parseSlashAppCommand("/settings", [])).toEqual({ kind: "config" });
    expect(parseSlashAppCommand("/checkpoint", [])).toEqual({ kind: "rewind" });
    expect(parseSlashAppCommand("/undo", [])).toEqual({ kind: "rewind" });
    expect(parseSlashAppCommand("/allowed-tools", [])).toEqual({ kind: "permissions" });
    expect(parseSlashAppCommand("/cost", [])).toEqual({ kind: "usage" }); // §71.1
    expect(parseSlashAppCommand("/stats", [])).toEqual({ kind: "usage" });
    expect(appCommandDescription("cost")).toBe(appCommandDescription("usage"));
    expect(parseSlashAppCommand("/bashes", [])).toEqual({ kind: "tasks" }); // §71.3
    for (const name of ["usage", "stats", "tasks", "bashes"]) expect(TERMINAL_ONLY.has(name), name).toBe(false);
  });

  it("keeps a built-in only the terminal has out of the chat", () => {
    expect(parseSlashAppCommand("/doctor", [])).toEqual({ kind: "terminalOnly", name: "doctor" });
  });

  it("keeps the terminal's screens the stream-json CLI does not list (2.1.347) out of the chat, their other names too", () => {
    for (const name of [
      "access", "artifacts", "autofix-pr", "background", "bg", "branch", "cd", "checkup", "chrome", "design-login", "desktop",
      "app", "fork", "list-agents", "peers", "mobile", "ios", "android", "passes", "powerup", "radio", "rate-limit-options",
      "remote-control", "rc", "remote-env", "restart", "update", "scroll-speed", "setup-bedrock", "setup-vertex", "share",
      "stickers", "subtask", "tags", "teleport", "tp", "tui", "voice", "web-setup", "workflows",
    ]) {
      expect(parseSlashAppCommand(`/${name}`, []), name).toEqual({ kind: "terminalOnly", name });
      expect(parseSlashAppCommand(`/${name} arg`, []), name).toEqual({ kind: "terminalOnly", name });
    }
  });

  // Skills, prompts and what the CLI runs in stream-json; `/new` and `/reset` are `/clear` (the engine's, §41.1).
  it("still sends skills, prompts and the commands that work to Claude", () => {
    for (const name of [
      "eval-builder", "review", "ship", "steward", "slides", "whiteboard", "motion", "schedule", "artifact-capabilities",
      "artifact-diagramming", "claude-in-chrome", "stop", "pr-comments", "ultraplan", "effort", "fast", "color", "goal", "focus",
      "recap", "advisor", "autocompact", "usage-credits", "reload-skills", "clear", "new", "reset",
    ]) {
      expect(parseSlashAppCommand(`/${name}`, []), name).toBeNull();
    }
  });

  it("§67.1: /add-dir is the app's own — with its path, or alone for the folder picker", () => {
    expect(parseSlashAppCommand("/add-dir ../other", [])).toEqual({ kind: "addDir", path: "../other" });
    expect(parseSlashAppCommand("  /add-dir   C:\\work\\shared lib  ", [])).toEqual({ kind: "addDir", path: "C:\\work\\shared lib" });
    expect(parseSlashAppCommand("/ADD-DIR", [])).toEqual({ kind: "addDir", path: "" });
    expect(parseSlashAppCommand("/add-dir a\nb", [])).toBeNull();
    expect(parseSlashAppCommand("/add-dirs", [])).toBeNull();
  });

  it("§70.3: /export and /copy are the app's own — with their argument", () => {
    expect(parseSlashAppCommand("/export chat.txt", [])).toEqual({ kind: "export", file: "chat.txt" });
    expect(parseSlashAppCommand("/copy 2", [])).toEqual({ kind: "copy", arg: "2" });
    expect(TERMINAL_ONLY.has("export")).toBe(false);
  });

  it("sends everything else to Claude as before", () => {
    for (const text of ["/clear", "/compact focus", "/btw what?", "/mcp", "/init", "/review", "/my-skill arg", "hello /model", "/", "/model\nsecond", "/modelx", "plain"]) {
      expect(parseSlashAppCommand(text, []), text).toBeNull();
    }
  });

  it("lets the user's own command of the same name win", () => {
    const own: SlashEntry[] = [
      { name: "status", description: "", argumentHint: "", isSkill: false, aliases: [], group: { kind: "project" } },
      { name: "hooks", description: "", argumentHint: "", isSkill: false, aliases: [], group: { kind: "mine" } },
      { name: "model", description: "", argumentHint: "", isSkill: false, aliases: [], group: { kind: "plugin", name: "acme" } },
      { name: "help", description: "", argumentHint: "", isSkill: false, aliases: [], group: { kind: "builtin" } },
    ];
    expect(parseSlashAppCommand("/status", own)).toBeNull();
    expect(parseSlashAppCommand("/hooks", own)).toBeNull();
    expect(parseSlashAppCommand("/model", own)).toBeNull();
    expect(parseSlashAppCommand("/help", own)).toEqual({ kind: "help" });
  });

  // Short names like /app, /update and /share are likely people's own: by name, or as a plugin command's alias.
  it("lets the user's own command win over a terminal-only name", () => {
    const entry = (name: string, group: SlashEntry["group"], aliases: string[] = []): SlashEntry => ({ name, description: "", argumentHint: "", isSkill: false, aliases, group });
    for (const group of [{ kind: "mine" }, { kind: "project" }, { kind: "plugin", name: "acme" }, { kind: "mcp", server: "acme" }] as SlashEntry["group"][]) {
      expect(parseSlashAppCommand("/app start", [entry("app", group)]), group.kind).toBeNull();
    }
    const plugin = [entry("acme:update", { kind: "plugin", name: "acme" }, ["update"]), entry("acme:help", { kind: "plugin", name: "acme" }, ["help"])];
    expect(parseSlashAppCommand("/update", plugin)).toBeNull();
    expect(parseSlashAppCommand("/share", plugin)).toEqual({ kind: "terminalOnly", name: "share" });
    expect(parseSlashAppCommand("/help", plugin)).toEqual({ kind: "help" }); // as in the terminal: a built-in's name before an alias
    expect(parseSlashAppCommand("/app", [entry("app", { kind: "builtin" })])).toEqual({ kind: "terminalOnly", name: "app" });
  });
});

// A plugin's skill is listed as `acme:plan` with the alias `plan` (§36.5): typed by its short name it is still the plugin's.
describe("a plugin's alias over /plan, /diff, /skills and /undo", () => {
  const names = ["plan", "diff", "skills", "undo"];
  const plugin = names.map((n) => ({ name: `acme:${n}`, description: "acme's", argumentHint: "", source: "plugin" as const, plugin: "acme", aliases: [n] }));

  it("goes to Claude, and the palette lists the plugin's alone", () => {
    const entries = slashEntries(caps(plugin), true);
    for (const name of names) {
      expect(parseSlashAppCommand(`/${name}`, entries), name).toBeNull();
      expect(parseSlashAppCommand(`/${name} the login`, entries), name).toBeNull();
      expect(entries.some((e) => e.name === name), name).toBe(false);
    }
    expect(parseSlashAppCommand("/rewind", entries)).toEqual({ kind: "rewind" }); // only the name the plugin took
  });

  it("the app's without one, and over a command the CLI itself lists by that name", () => {
    const none = slashEntries(caps([]), true);
    expect(names.map((n) => parseSlashAppCommand(`/${n}`, none)?.kind)).toEqual(["plan", "diff", "skills", "rewind"]);
    const listed = slashEntries(caps([...plugin, { name: "plan", description: "Enable plan mode", argumentHint: "", source: "builtin" as const }]), true);
    expect(parseSlashAppCommand("/plan", listed)).toEqual({ kind: "plan", description: "" }); // the CLI runs its own name first
  });
});

// A managed policy's skill has no mark the engine knows (source `unknown`, §36.5): it takes the names the app answers only
// now. An older one stays the app's: the CLI's own /model could lose its mark.
it("a command of unknown source takes only the new names", () => {
  const names = ["plan", "diff", "skills", "undo", "update", "app"];
  const older = ["model", "config", "status", "doctor", "vim"];
  const entries = slashEntries(caps([...names, ...older].map((name) => ({ name, description: "acme's (managed)", argumentHint: "", source: "unknown" as const }))), true);
  for (const name of names) {
    expect(parseSlashAppCommand(`/${name}`, entries), name).toBeNull();
    expect(entries.find((e) => e.name === name)?.description, name).toBe("acme's (managed)");
  }
  expect(older.map((name) => parseSlashAppCommand(`/${name}`, entries))).toEqual([{ kind: "model", name: "" }, { kind: "config" }, { kind: "status" }, { kind: "terminalOnly", name: "doctor" }, { kind: "terminalOnly", name: "vim" }]);
  expect(entries.find((e) => e.name === "model")?.description).toBe(appCommandDescription("model"));
  // a bare name (an engine before §36 sends names only) may be the CLI's own: the app's, as before
  const bare = slashEntries({ slashCommands: ["status"], skills: [], plugins: [], mcpServers: [] } as unknown as SessionCapabilities, true);
  expect(parseSlashAppCommand("/status", bare)).toEqual({ kind: "status" });
});

describe("the palette", () => {
  it("lists the app commands with what they do here", () => {
    const entries = slashEntries(caps([
      { name: "model", description: "Set the AI model", argumentHint: "", source: "builtin" },
      { name: "doctor", description: "Diagnose the installation", argumentHint: "", source: "builtin" },
      { name: "status", description: "Project status", argumentHint: "", source: "project" },
    ] as SessionCapabilities["commands"]), true);
    const by = new Map(entries.map((e) => [e.name, e]));
    for (const name of APP_COMMAND_NAMES.filter((n) => n !== "status")) {
      expect(by.get(name)?.group, name).toEqual({ kind: "builtin" });
      expect(by.get(name)?.description, name).toBe(appCommandDescription(name));
    }
    expect(by.get("model")?.argumentHint).toBe("[model]");
    expect(by.get("add-dir")?.argumentHint).toBe("[path]"); // §67.1
    expect(by.get("add-dir")?.description).toBe("Let Claude work in a directory outside the project too");
    expect(by.get("exit")?.aliases).toEqual(["quit"]);
    expect(by.get("status")?.group).toEqual({ kind: "project" });
    expect(by.get("status")?.description).toBe("Project status");
    expect(by.get("doctor")?.description).toBe(terminalOnlyDescription("Diagnose the installation"));
    const names = entries.map((e) => e.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })));
  });

  it("leaves them out unless asked (a terminal chat has the TUI's own)", () => {
    const entries = slashEntries(caps([{ name: "hooks", description: "Manage hooks", argumentHint: "", source: "builtin" }] as SessionCapabilities["commands"]));
    expect(entries.some((e) => e.name === "model")).toBe(false);
    expect(entries.find((e) => e.name === "hooks")?.description).toBe("Manage hooks");
  });

  it("finds /exit by the terminal's /quit", () => {
    const shown = flattenSections(slashSections(slashEntries(caps([]), true), "quit", []));
    expect(shown[0]?.name).toBe("exit");
  });
});
