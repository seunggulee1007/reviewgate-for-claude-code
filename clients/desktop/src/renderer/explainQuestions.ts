/**
 * §77: two one-click side questions on a diff — "문법 설명" on a line, a selection or a hunk, and "변경 요약" on a file. Plain
 * side questions (§21: read-only, a fork of the chat, the main conversation untouched); only the question is built here.
 * The same text and rules as Core `SideQuestionText.syntaxQuestion` / `summaryQuestion` (Mac). §80.1: the ask composer's
 * chips ("뭐 하는 코드야?" …) and the place they name, as Core `SideQuestionText` will build them (the same vectors).
 */
import { t } from "./i18n";

/** At most this many lines / characters of code go into the question (the side context carries the hunk anyway). */
export const EXPLAIN_CODE_MAX_LINES = 60;
export const EXPLAIN_CODE_MAX_CHARS = 4000;

const LANGUAGES: Readonly<Record<string, string>> = {
  py: "Python", pyi: "Python", js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JavaScript (JSX)",
  ts: "TypeScript", mts: "TypeScript", cts: "TypeScript", tsx: "TypeScript (TSX)", java: "Java", kt: "Kotlin",
  kts: "Kotlin", swift: "Swift", go: "Go", rs: "Rust", rb: "Ruby", php: "PHP", cs: "C#", cpp: "C++",
  cc: "C++", cxx: "C++", hpp: "C++", c: "C", h: "C", m: "Objective-C", mm: "Objective-C++", scala: "Scala",
  groovy: "Groovy", gradle: "Gradle (Groovy)", dart: "Dart", lua: "Lua", r: "R", pl: "Perl", sql: "SQL",
  sh: "Shell", bash: "Bash", zsh: "Zsh", ps1: "PowerShell", vue: "Vue", jsp: "JSP", html: "HTML", css: "CSS",
  scss: "SCSS", xml: "XML", yml: "YAML", yaml: "YAML", json: "JSON", toml: "TOML", md: "Markdown",
};

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1) || path;

/** The extension as written ("" when none; a dot file like `.env` has none). */
function extOf(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

/** The language a path is written in, by extension (null: none known). */
export function languageName(path: string): string | null {
  return LANGUAGES[extOf(path).toLowerCase()] ?? null;
}

/** The code as sent: blank lines around it trimmed, ≤ 60 lines and ≤ 4000 characters ("…" marks a cut); null when empty. */
export function clippedCode(code: string | null | undefined): string | null {
  if (code == null) return null;
  const lines = code.split("\n");
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  if (lines.length === 0) return null;
  let cut = lines.length > EXPLAIN_CODE_MAX_LINES;
  let text = lines.slice(0, EXPLAIN_CODE_MAX_LINES).join("\n");
  if (text.length > EXPLAIN_CODE_MAX_CHARS) {
    text = text.slice(0, EXPLAIN_CODE_MAX_CHARS);
    cut = true;
  }
  return cut ? `${text}\n…` : text;
}

/** The code as the questions send it: a blank line, then fenced (``` or ~~~ when it holds ```), tagged by extension; "" without code. */
function fencedCode(path: string, code: string | null | undefined): string {
  const body = clippedCode(code);
  if (body === null) return "";
  const fence = body.includes("```") ? "~~~" : "```";
  const ext = extOf(path).toLowerCase();
  const tag = /^[a-z0-9]+$/.test(ext) ? ext : "";
  return `\n\n${fence}${tag}\n${body}\n${fence}`;
}

/** "문법 설명: sync.py:42" + what to explain + the code (`code` null: the anchor's hunk is the context). */
export function syntaxQuestion(path: string, line: number | null, code: string | null): string {
  const place = line === null ? fileName(path) : `${fileName(path)}:${line}`;
  const language = languageName(path) ?? (extOf(path) || fileName(path));
  return (
    t("Explain the syntax: {0}", place) +
    "\n" +
    t(
      "Explain the {0} syntax used here to someone who does not use the language often:\n- name each construct (syntax, keywords, operators, built-in functions or libraries) one by one\n- explain how it actually works (order of execution, how the value is built, when it is evaluated)\n- add a very short example, or what it resembles in other common languages, where it helps\nLeave out review opinions on whether the change is right — only the syntax and how it works.",
      language,
    ) +
    fencedCode(path, code)
  );
}

// ---------------------------------------------------------------- §80 ask at the code

/** §80.1: the composer's one-click questions, in its order. */
export const ASK_CHIPS = ["does", "why", "risky", "syntax"] as const;
export type AskChip = (typeof ASK_CHIPS)[number];

/** "뭐 하는 코드야?", "왜 이렇게 바꿨어?", "위험한 데 있어?", "문법 설명해 줘". */
export function chipLabel(chip: AskChip): string {
  return chip === "does" ? t("What does this do?") : chip === "why" ? t("Why this change?") : chip === "risky" ? t("Anything risky?") : t("Explain the syntax");
}

/** §80.1: the place a question names — `OrderService.java:42`, `OrderService.java:40–52` (a selection), `OrderService.java` (a hunk). */
export function askPlace(path: string, line?: number | null, last?: number | null): string {
  const name = fileName(path);
  if (line == null) return name;
  return last != null && last > line ? `${name}:${line}–${last}` : `${name}:${line}`;
}

/** Where a chip asks: the first line (none: a hunk), the last line of a selection, its code, the one line's code (§77). */
export type AskAt = { line?: number | null; last?: number | null; code?: string | null; lineText?: string | null };

/**
 * §80.1: a chip's question — its first line naming the place, a blank line, its body, then a selection's code fenced as
 * §77. "문법 설명해 줘" is §77's syntax question unchanged (a line's code is the line; a selection's, the selection).
 */
export function chipQuestion(chip: AskChip, path: string, at: AskAt): string {
  if (chip === "syntax") return syntaxQuestion(path, at.line ?? null, at.code ?? at.lineText ?? null);
  const place = askPlace(path, at.line, at.last);
  const [head, body] =
    chip === "does"
      ? [t("What does this do? {0}", place), t("Explain in a few short lines what this code does and what it is for in this change. No headings.")]
      : chip === "why"
        ? [t("Why this change? {0}", place), t("Why was it changed this way? Answer from this conversation when it says so; otherwise say that it is a guess. A few short lines.")]
        : [t("Anything risky? {0}", place), t("Could anything here break — a bug, lost data, security, behaviour callers rely on? Name the line for each. If nothing stands out, say so. A few short lines.")];
  return `${head}\n\n${body}${fencedCode(path, at.code)}`;
}

/** "변경 요약: OrderService.java" + what the summary holds. */
export function summaryQuestion(path: string): string {
  return (
    t("Summarize the change: {0}", fileName(path)) +
    "\n" +
    t(
      "Summarize this file's change so a reviewer understands it quickly:\n1. What changed — 3 to 5 short lines, only what matters\n2. Why — from this conversation when it says so; otherwise say it is a guess\n3. Where to look closely when reviewing — one or two places, if any\nKeep it short.",
    )
  );
}
