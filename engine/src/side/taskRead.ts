/**
 * §75.2 `task_read`: a fresh read-only Claude query reads a task from the user's tracker with one MCP server's tools and
 * answers one JSON object — the title, the values a task rule needs and a short summary of what to do.
 */

/** §75.2: the answer's limits (characters). */
export const TASK_READ_TITLE_MAX = 300;
export const TASK_READ_FIELD_MAX = 200;
export const TASK_READ_SUMMARY_MAX = 4000;
/** §75.2: the query is stopped after this long (`task_read_failed:timeout`). */
export const TASK_READ_TIMEOUT_MS = 120_000;

export type TaskReadField = { name: string; hint?: string };
export type TaskReadRequest = { ref: string; server: string; fields: TaskReadField[] };
export type TaskReadAnswer = { title: string; fields: Record<string, string>; summary: string };

export const TASK_READ_SYSTEM =
  "You read one task from the user's task tracker for ReviewGate, with the tools of the one MCP server named in the " +
  "request. Nothing else can run here and you change nothing: do not create, update or comment on anything. Answer with " +
  "ONLY one JSON object — no prose before or after it.";

/** The command's `ref`, `server` and `fields` checked; null → `bad_task_read`. Names are trimmed and kept once. */
export function taskReadRequest(ref: unknown, server: unknown, fields: unknown): TaskReadRequest | null {
  if (typeof ref !== "string" || !ref.trim() || typeof server !== "string" || !server.trim() || !Array.isArray(fields)) return null;
  const out: TaskReadField[] = [];
  for (const f of fields) {
    const o = f && typeof f === "object" ? (f as { name?: unknown; hint?: unknown }) : null;
    const name = typeof o?.name === "string" ? o.name.trim() : "";
    if (!name || (o?.hint !== undefined && typeof o.hint !== "string")) return null;
    if (out.some((x) => x.name === name)) continue;
    const hint = typeof o?.hint === "string" ? o.hint.replace(/\s+/g, " ").trim() : "";
    out.push(hint ? { name, hint } : { name });
  }
  return { ref: ref.trim(), server: server.trim(), fields: out };
}

/** The query's prompt: the task to read, the server whose tools read it (`toolPrefix`), the JSON shape and each field's hint. */
export function taskReadPrompt(req: TaskReadRequest, toolPrefix: string): string {
  const fields = Object.fromEntries(req.fields.map((f) => [f.name, "…"]));
  const lines = [
    `Read this task: ${req.ref}`,
    `Use the tools of the MCP server "${req.server}" (${toolPrefix}…) to read it.`,
    "",
    "Answer with ONLY one JSON object in this shape (every value a string):",
    JSON.stringify({ title: "<the task's title>", fields, summary: "<at most 1 500 characters: what to do, in the task's language>" }),
  ];
  if (req.fields.length > 0) {
    lines.push("", "The fields:");
    for (const f of req.fields) lines.push(`- ${f.name}${f.hint ? `: ${f.hint}` : ""}`);
  }
  lines.push("", 'A value you cannot find is "".');
  return lines.join("\n");
}

/** The index of the `}` closing the object that opens at `start` (strings and escapes skipped); -1 when it never closes. */
function closingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

/**
 * §75.2: the first JSON object of the answer (one surrounding code fence stripped): strings only, a field it does not name
 * (or names with a non-string) is "", each cut at its limit. Null when the answer holds no JSON object.
 */
export function parseTaskRead(text: string, names: readonly string[]): TaskReadAnswer | null {
  const t = text.replace(/\r\n/g, "\n").trim();
  const fence = /(`{3,})[^\n`]*\n([\s\S]*?)\n\1/.exec(t);
  const body = fence ? fence[2]! : t;
  for (let i = body.indexOf("{"); i >= 0; i = body.indexOf("{", i + 1)) {
    const end = closingBrace(body, i);
    if (end < 0) break;
    let v: unknown;
    try {
      v = JSON.parse(body.slice(i, end + 1));
    } catch {
      continue;
    }
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const o = v as { title?: unknown; fields?: unknown; summary?: unknown };
    const str = (x: unknown, max: number): string => (typeof x === "string" ? x.trim().slice(0, max) : "");
    const given = o.fields && typeof o.fields === "object" && !Array.isArray(o.fields) ? (o.fields as Record<string, unknown>) : {};
    return {
      title: str(o.title, TASK_READ_TITLE_MAX),
      fields: Object.fromEntries(names.map((n) => [n, str(Object.hasOwn(given, n) ? given[n] : undefined, TASK_READ_FIELD_MAX)])),
      summary: str(o.summary, TASK_READ_SUMMARY_MAX),
    };
  }
  return null;
}
