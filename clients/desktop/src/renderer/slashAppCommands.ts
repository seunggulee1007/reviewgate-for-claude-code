/**
 * MARK: b-slash — docs/PROTOCOL.md §56.5: the terminal's built-in slash commands typed in a classic chat. Its CLI runs in
 * stream-json, where the interactive built-ins (/model, /resume, /config …) do nothing visible — so the app answers them
 * with its own screens (src/renderer/slashAppRun.ts), and a built-in it has none for is never sent: the card over the box
 * offers a terminal chat. §67.1: /add-dir is the app's own (src/renderer/addedDirs.ts); §70.3 /export and /copy too (src/renderer/chatExport.ts). /clear, /compact, /btw and /mcp keep their own paths; prompt built-ins (/init, /review …) and the
 * user's own commands go to Claude. As on the Mac (Core SlashAppCommands.swift).
 */
import { copyDescription, exportDescription } from "./chatExport"; // §70.3
import { usageDescription } from "./usageReport"; // §71.1
import { todosDescription } from "./todoChecklist"; // §71.2
import { tasksDescription } from "./background"; // §71.3
import { hooksDescription } from "./hooksList"; // §72.1
import { outputStyleDescription } from "./outputStyles"; // §72.2
import { PLUGIN_HINT, pluginDescription, reloadPluginsDescription } from "./pluginManager"; // §72.3
import { t } from "./i18n";
import type { SlashEntry } from "./slashCommands";

export type SlashAppCommand =
  | { kind: "model"; name: string }
  /** §67.1 `/add-dir [path]`: "" opens the folder picker. */
  | { kind: "addDir"; path: string }
  /** §70.3 `/export [file]`: "" opens the export dialog. */
  | { kind: "export"; file: string }
  /** §70.3 `/copy [N]`: the argument as typed ("" is the latest answer). */
  | { kind: "copy"; arg: string }
  /** `/plan [description]`: plan mode, as the mode menu switches to it; with a description, that is sent once it is on. */
  | { kind: "plan"; description: string }
  /** `/plan open`: the plan that waits for an answer, at full size (the terminal opens its plan file). */
  | { kind: "openPlan" }
  /** `/diff`: the review's diff pane, opened when it is collapsed (never closed). */
  | { kind: "diff" }
  /** `/skills`: the applied extensions, as `/memory` — they list the session's skills and commands. */
  | { kind: "skills" }
  | { kind: "resume" | "rewind" | "context" | "permissions" | "agents" | "memory" | "config" | "help" | "status" | "exit" | "rename" }
  /** §71.1 `/usage` (the terminal's `/cost` and `/stats` are its aliases): the usage dialog. */
  | { kind: "usage" }
  /** §71.2 `/todos`: Claude's to-do checklist over the box. The CLI has no such command any more; the app keeps it. */
  | { kind: "todos" }
  /** §71.3 `/tasks` (the terminal's `/bashes` is its alias): the background work, with stop. */
  | { kind: "tasks" }
  /** §72.1 `/hooks`: the hooks in effect, read-only (components/dialogs/HooksDialog.tsx). */
  | { kind: "hooks" }
  /** §72.2 `/output-style [style]`: "" opens the style dialog; a name switches at once (any case, as the terminal's). */
  | { kind: "outputStyle"; name: string }
  /** §72.3 `/plugin [subcommand]` (the terminal's `/plugins` and `/marketplace` too): the plugin dialog (pluginManager.ts `parsePluginRequest`). */
  | { kind: "plugin"; arg: string }
  /** §72.3 `/reload-plugins [--force]`: the session's plugins again, with the terminal's summary. */
  | { kind: "reloadPlugins"; force: boolean }
  | { kind: "terminalOnly"; name: string };

/** The app's commands, as the palette lists them (each the terminal's name). */
export const APP_COMMAND_NAMES = ["add-dir", "agents", "config", "context", "copy", "diff", "exit", "export", "help", "hooks", "memory", "model", "output-style", "permissions", "plan", "plugin", "reload-plugins", "rename", "resume", "rewind", "skills", "status", "tasks", "todos", "usage"] as const;
type AppName = (typeof APP_COMMAND_NAMES)[number];

/** The terminal's other names for them. */
export const APP_COMMAND_ALIASES: Readonly<Record<string, AppName>> = {
  continue: "resume",
  quit: "exit",
  settings: "config",
  checkpoint: "rewind",
  undo: "rewind",
  "allowed-tools": "permissions",
  cost: "usage", // §71.1: the commands reference — "`/cost` and `/stats` are aliases"
  stats: "usage",
  bashes: "tasks", // §71.3: "`/tasks` … Also available as `/bashes`"
  plugins: "plugin", // §72.3: "`/plugins` and `/marketplace` are aliases for `/plugin`"
  marketplace: "plugin",
};

const EARLIER_TERMINAL_ONLY = [
  "bug", "changelog", "doctor", "extra-usage", "feedback", "ide", "install-github-app", "install-slack-app", "keybindings",
  "login", "logout", "migrate-installer", "privacy-settings", "release-notes", "sandbox", "statusline", "terminal-setup",
  "theme", "upgrade", "vim",
];
/** Added with `/plan`, `/diff`, `/skills` and `/undo` (CLI 2.1.347). */
const LATER_TERMINAL_ONLY = [
  "access", "android", "app", "artifacts", "autofix-pr", "background", "bg", "branch", "cd", "checkup", "chrome",
  "design-login", "desktop", "fork", "ios", "list-agents", "mobile", "passes", "peers", "powerup", "radio",
  "rate-limit-options", "rc", "remote-control", "remote-env", "restart", "scroll-speed", "setup-bedrock", "setup-vertex",
  "share", "stickers", "subtask", "tags", "teleport", "tp", "tui", "update", "voice", "web-setup", "workflows",
];

/**
 * The terminal's built-ins that only its own screen has (CLI 2.x; its other names for them are listed too, the card says what
 * was typed) — the app has nothing to show for them, and the CLI does not run them in stream-json.
 */
export const TERMINAL_ONLY: ReadonlySet<string> = new Set([...EARLIER_TERMINAL_ONLY, ...LATER_TERMINAL_ONLY]);

/** A command of the user, a project, a plugin or an MCP server (not the CLI's own) — or, over one of `YIELD_TO_FOREIGN`, of unknown source. */
const isUsersOwn = (e: SlashEntry, typed: string): boolean => (e.foreign === true && YIELD_TO_FOREIGN.has(typed)) || e.group.kind !== "builtin" && e.group.kind !== "other";

/**
 * The app's names a command of the user's takes by its alias too, as it does a terminal-only one: a plugin's `acme:plan`
 * (alias `plan`) ran by its short name before the app answered these (§36.5).
 */
const YIELD_TO_ALIASES: ReadonlySet<string> = new Set(["plan", "diff", "skills", "undo"]);

/**
 * The names a command of unknown source (`foreign`) takes from the app: the ones that went to the CLI until the app answered
 * them. Over the others it stays the app's, as before — it may be the CLI's own with its mark missing, and `/model` must not
 * stop opening the picker for that.
 */
const YIELD_TO_FOREIGN: ReadonlySet<string> = new Set([...YIELD_TO_ALIASES, ...LATER_TERMINAL_ONLY]);

/** A command of the user, a project, a plugin or an MCP server has the alias `typed`, and the CLI lists none of that very name (which it would run first). */
const isUsersAlias = (typed: string, entries: readonly SlashEntry[]): boolean =>
  !entries.some((e) => e.name.toLowerCase() === typed) && entries.some((e) => isUsersOwn(e, typed) && e.aliases.some((a) => a.toLowerCase() === typed));

const isAppName = (name: string): name is AppName => (APP_COMMAND_NAMES as readonly string[]).includes(name);

/**
 * `text` (one line, `/name [args]` — `/plan`'s description may have more) as the app's command; null when it goes to Claude as before — another command, a
 * message, or a command of the same name that is the user's own (theirs wins: a project's `/status` keeps working). Over a
 * terminal-only name and `YIELD_TO_ALIASES` their command's alias wins too (`/update` for `acme:update`): the CLI here runs it, as it has no other.
 */
export function parseSlashAppCommand(text: string, entries: readonly SlashEntry[]): SlashAppCommand | null {
  const trimmed = text.trim();
  const m = /^\/(\S+)(?:\s+([^]*))?$/.exec(trimmed);
  if (!m) return null;
  const typed = m[1]!.toLowerCase();
  const named = entries.find((e) => e.name.toLowerCase() === typed);
  if (named && isUsersOwn(named, typed)) return null;
  const name = APP_COMMAND_ALIASES[typed] ?? typed;
  if ((YIELD_TO_ALIASES.has(typed) || TERMINAL_ONLY.has(name)) && isUsersAlias(typed, entries)) return null;
  if (name !== "plan" && /[\r\n]/.test(trimmed)) return null;
  if (isAppName(name)) {
    if (name === "model") return { kind: "model", name: (m[2] ?? "").trim() };
    if (name === "add-dir") return { kind: "addDir", path: (m[2] ?? "").trim() }; // §67.1
    if (name === "export") return { kind: "export", file: (m[2] ?? "").trim() }; // §70.3
    if (name === "copy") return { kind: "copy", arg: (m[2] ?? "").trim() };
    if (name === "plan") {
      const description = (m[2] ?? "").trim();
      return description.toLowerCase() === "open" ? { kind: "openPlan" } : { kind: "plan", description };
    }
    if (name === "output-style") return { kind: "outputStyle", name: (m[2] ?? "").trim() }; // §72.2
    if (name === "plugin") return { kind: "plugin", arg: (typed === "marketplace" ? `marketplace ${m[2] ?? ""}` : (m[2] ?? "")).trim() }; // §72.3
    if (name === "reload-plugins") return { kind: "reloadPlugins", force: ["--force", "force"].includes((m[2] ?? "").trim().toLowerCase()) };
    return { kind: name };
  }
  return TERMINAL_ONLY.has(name) ? { kind: "terminalOnly", name } : null;
}

/** The palette's line for one of `APP_COMMAND_NAMES`; null for any other name. */
export function appCommandDescription(name: string): string | null {
  switch (name) {
    case "add-dir": return t("Let Claude work in a directory outside the project too"); // §67.1
    case "agents": return t("Show the agent panel");
    case "config": return t("Open Settings");
    case "context": return t("Show how full the context is — and compact it");
    case "copy": return copyDescription(); // §70.3
    case "diff": return t("Show the diff pane with this chat's changes");
    case "export": return exportDescription();
    case "exit": return t("Close this chat tab — it stays in the chat history");
    case "help": return t("Show the keyboard shortcuts");
    case "hooks": return hooksDescription(); // §72.1
    case "output-style": return outputStyleDescription(); // §72.2
    case "plugin": case "plugins": case "marketplace": return pluginDescription(); // §72.3
    case "reload-plugins": return reloadPluginsDescription();
    case "memory": return t("Show CLAUDE.md and the memory files Claude reads");
    case "model": return t("Choose the model — or type one: /model sonnet");
    case "permissions": return t("Open Settings › permissions");
    case "plan": return t("Switch to plan mode — or type what to plan: /plan add a login page");
    case "rename": return t("Rename this chat");
    case "resume": return t("Open the chat history to resume an earlier chat");
    case "rewind": return t("Rewind to before your last message");
    case "skills": return t("Show the skills and commands Claude can use here");
    case "status": return t("Show the model, effort, session and MCP servers");
    case "todos": return todosDescription(); // §71.2
    case "tasks": case "bashes": return tasksDescription(); // §71.3
    case "usage": case "cost": case "stats": return usageDescription(); // §71.1 (the terminal lists its aliases too)
    default: return null;
  }
}

export const appCommandHint = (name: string): string =>
  name === "model" ? "[model]" : name === "add-dir" ? "[path]" : name === "export" ? "[file]" : name === "copy" ? "[N]" : name === "output-style" ? "[style]" : name === "plan" ? "[open|description]" : name === "plugin" ? PLUGIN_HINT : name === "reload-plugins" ? "[--force]" : "";

/** The palette's line for a built-in only the terminal has. */
export function terminalOnlyDescription(original: string): string {
  const note = t("Terminal chats only");
  return original ? `${note} — ${original}` : note;
}

/** The card's words for a built-in only the terminal has. */
export function terminalOnlyNotice(): string {
  return t("This command works in a terminal chat");
}

/** The palette's entries: the app's meaning over a built-in the CLI lists, the missing ones added (sorted by the caller). */
export function withAppCommands(entries: SlashEntry[]): SlashEntry[] {
  const out = entries.map((e) => {
    if (isUsersOwn(e, e.name)) return e;
    const app = appCommandDescription(e.name);
    if (app !== null) return { ...e, description: app, argumentHint: appCommandHint(e.name) };
    return TERMINAL_ONLY.has(e.name) ? { ...e, description: terminalOnlyDescription(e.description) } : e;
  });
  for (const name of APP_COMMAND_NAMES) {
    if (out.some((e) => e.name === name)) continue;
    if (YIELD_TO_ALIASES.has(name) && isUsersAlias(name, entries)) continue; // a plugin's takes it by its alias: that is what typing it runs
    const aliases = Object.keys(APP_COMMAND_ALIASES).filter((a) => APP_COMMAND_ALIASES[a] === name).sort();
    out.push({ name, description: appCommandDescription(name) ?? "", argumentHint: appCommandHint(name), isSkill: false, aliases, group: { kind: "builtin" } });
  }
  return out;
}
