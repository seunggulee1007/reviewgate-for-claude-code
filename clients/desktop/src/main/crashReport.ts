/**
 * MARK: crash-report — "send the error after a crash", as the Mac's CrashReport.swift (Core): the last run's crash is offered
 * once at the next launch as a GitHub issue whose title and body are already filled in (masked, under 7,000 characters).
 *
 * What counts as a crash: main's `uncaughtException` / `unhandledRejection` (the engine runs in main, so its crash is one of
 * these), a renderer gone (`render-process-gone`) or another child process gone (`child-process-gone`) for any reason but a
 * clean exit or a kill — each written to `last-crash.json` in userData before the app goes on or exits — and, without a
 * record, a minidump newer than the last one offered under `app.getPath('crashDumps')` (a native crash of main; the dump is
 * never read or sent, only its name and date). Pure Node: main.ts wires it to Electron.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { redactLog } from "./logRedact.js";
import type { CrashNotice } from "../shared/ipc.js";

export const CRASH_RECORD = "last-crash.json";
/** The newest minidump offered (or seen with a record): `{ "dump": <mtime ms> }`. */
export const CRASH_SEEN = "crash-seen.json";
/** A crash older than this is not brought up any more. */
export const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** GitHub's new-issue page takes about 8 KB of link; this leaves room. */
export const MAX_URL_LENGTH = 7000;

export type CrashRecord = {
  /** `uncaughtException`, `unhandledRejection`, `render-process-gone`, `child-process-gone` or `native`. */
  kind: string;
  /** ISO time of the crash (of the dump for `native`). */
  at: string;
  version: string;
  platform: string;
  /** `crashed`, `oom`, `abnormal-exit`, … (a process gone). */
  reason?: string;
  exitCode?: number;
  /** The process that went (`GPU`, `Utility: Network Service`, a renderer). */
  process?: string;
  /** The error's first line, masked. */
  message?: string;
  /** The stack (or the dump's file name), masked. */
  lines?: string[];
};

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const MAC_USER_RE = /\/Users\/(?!Shared\b)[^/\s"'\\:]+/g;
const WINDOWS_USER_RE = /\b[A-Za-z]:(?:\\\\|\\|\/)+Users(?:\\\\|\\|\/)+[^\\/\s"':]+/gi;

/** `redactLog` (home folder, keys, tokens, opaque runs) plus any user's folder (`/Users/<name>`, `C:\Users\<name>` → `~`) and UUIDs. */
export function redactCrash(text: string, home: string = homedir(), platform: NodeJS.Platform = process.platform): string {
  return redactLog(text, home, platform).replace(MAC_USER_RE, "~").replace(WINDOWS_USER_RE, "~").replace(UUID_RE, "<id>");
}

/** The record of a crash in main (`uncaughtException` / `unhandledRejection`), masked. */
export function errorRecord(kind: string, err: unknown, version: string, platform: string, now: Date = new Date(), home: string = homedir()): CrashRecord {
  const text = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
  const lines = text.split(/\r?\n/).map((l) => redactCrash(l, home));
  return { kind, at: now.toISOString(), version, platform, message: lines[0] ?? "", lines: lines.slice(1).map((l) => l.trim()).filter(Boolean) };
}

/** A process gone for a reason worth a report: not a clean exit, not a kill (Task Manager, the app's own quit). */
export function isCrashReason(reason: string): boolean {
  return reason !== "clean-exit" && reason !== "killed";
}

/** The record of a renderer or child process gone. */
export function goneRecord(kind: string, details: { reason: string; exitCode: number; process: string }, version: string, platform: string, now: Date = new Date()): CrashRecord {
  return { kind, at: now.toISOString(), version, platform, reason: details.reason, exitCode: details.exitCode, process: details.process };
}

/** Written before the app goes on or exits; never throws (a crash handler must not crash). A newer record replaces an older one. */
export function writeCrashRecord(dir: string, record: CrashRecord): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, CRASH_RECORD), JSON.stringify(record, null, 2));
  } catch {
    /* best effort */
  }
}

function readJSON(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** The minidumps under `dir` (any depth up to 3 — Crashpad's layout differs per platform and version): name and mtime. */
export function listDumps(dir: string, depth = 3): { name: string; mtime: number }[] {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return depth > 0 ? listDumps(path, depth - 1) : [];
    if (!e.name.endsWith(".dmp")) return [];
    try {
      return [{ name: e.name, mtime: statSync(path).mtimeMs }];
    } catch {
      return [];
    }
  });
}

/**
 * At launch: the crash to offer, once — the record (read and deleted), else the newest minidump newer than the last one
 * offered and at most `MAX_AGE_MS` old. Every dump there now counts as seen either way.
 */
export function takeCrash(opts: { dir: string; dumps: string; version: string; platform: string; now?: number }): CrashRecord | null {
  const now = opts.now ?? Date.now();
  const recordPath = join(opts.dir, CRASH_RECORD);
  const raw = readJSON(recordPath);
  if (raw !== null) {
    try {
      rmSync(recordPath, { force: true });
    } catch {
      /* offered once even so: the seen mark below */
    }
  }
  const record = validRecord(raw);
  const seenPath = join(opts.dir, CRASH_SEEN);
  const seen = (readJSON(seenPath) as { dump?: unknown } | null)?.dump;
  const lastSeen = typeof seen === "number" ? seen : 0;
  const dumps = listDumps(opts.dumps);
  const newest = dumps.reduce<{ name: string; mtime: number } | null>((a, d) => (a === null || d.mtime > a.mtime ? d : a), null);
  if (newest && newest.mtime > lastSeen) {
    try {
      writeFileSync(seenPath, JSON.stringify({ dump: newest.mtime }));
    } catch {
      /* best effort */
    }
  }
  if (record) return now - Date.parse(record.at) <= MAX_AGE_MS ? record : null;
  if (!newest || newest.mtime <= lastSeen || now - newest.mtime > MAX_AGE_MS) return null;
  return { kind: "native", at: new Date(newest.mtime).toISOString(), version: opts.version, platform: opts.platform, lines: [`minidump: ${newest.name}`] };
}

function validRecord(raw: unknown): CrashRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.kind !== "string" || typeof r.at !== "string" || Number.isNaN(Date.parse(r.at))) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    kind: r.kind,
    at: r.at,
    version: str(r.version) ?? "?",
    platform: str(r.platform) ?? "?",
    ...(str(r.reason) ? { reason: str(r.reason) } : {}),
    ...(typeof r.exitCode === "number" ? { exitCode: r.exitCode } : {}),
    ...(str(r.process) ? { process: str(r.process) } : {}),
    ...(str(r.message) ? { message: str(r.message) } : {}),
    ...(Array.isArray(r.lines) ? { lines: r.lines.filter((l): l is string => typeof l === "string") } : {}),
  };
}

/** "uncaughtException: TypeError: x is undefined", "render-process-gone (crashed, exit 5)", "native crash". */
export function crashHeadline(record: CrashRecord): string {
  if (record.kind === "native") return "native crash";
  if (record.reason) return `${record.kind} (${[record.reason, record.exitCode !== undefined ? `exit ${record.exitCode}` : null].filter(Boolean).join(", ")})`;
  return record.message ? `${record.kind}: ${record.message}` : record.kind;
}

export function crashNotice(record: CrashRecord): CrashNotice {
  return { headline: crashHeadline(record), version: record.version };
}

// ---------------------------------------------------------------- the prefilled issue

export type IssueBlock = { heading: string; lines: string[]; keepsEnd?: boolean; minLines?: number; trimmed?: number };
export type IssueDraft = { title: string; summary: string[]; blocks: IssueBlock[] };

/** The crash, then the diagnostics (Help › Copy Diagnostics' JSON) — every line masked. */
export function crashIssueDraft(record: CrashRecord, diagnostics: string, home: string = homedir()): IssueDraft {
  const clean = (s: string) => redactCrash(s, home);
  const summary = [`app: ReviewGate ${record.version}`, `platform: ${record.platform}`, `kind: ${record.kind}`];
  if (record.process) summary.push(`process: ${record.process}`);
  if (record.reason) summary.push(`reason: ${record.reason}` + (record.exitCode !== undefined ? ` · exit ${record.exitCode}` : ""));
  if (record.message) summary.push(`error: ${record.message}`);
  summary.push(`time: ${record.at}`);
  return {
    title: `Crash: ${crashHeadline(record).slice(0, 120)} — ReviewGate ${record.version}`,
    summary: summary.map(clean),
    blocks: [
      { heading: record.kind === "native" ? "Crash dump" : "Stack", lines: (record.lines ?? []).map(clean), minLines: 8 },
      { heading: "Diagnostics", lines: diagnostics.split(/\r?\n/).map(clean) },
    ],
  };
}

/** The issue's text (Markdown): a note, the summary, then each block in a code fence. */
export function issueBody(draft: IssueDraft): string {
  const out = ["_Filled in by ReviewGate — home folders and identifiers are masked. Review it, add what you were doing, then submit._", ""];
  out.push(...draft.summary.map((l) => `- ${l}`));
  let anyTrimmed = false;
  for (const b of draft.blocks) {
    const trimmed = b.trimmed ?? 0;
    if (b.lines.length === 0 && trimmed === 0) continue;
    out.push("", `### ${b.heading}`, "```");
    if (trimmed > 0 && b.keepsEnd) out.push(`… (${trimmed} earlier lines)`);
    out.push(...b.lines.map((l) => l.replaceAll("```", "'''")));
    if (trimmed > 0 && !b.keepsEnd) out.push(`… (${trimmed} more lines)`);
    out.push("```");
    anyTrimmed ||= trimmed > 0;
  }
  if (anyTrimmed) out.push("", "_Trimmed to fit the link — ReviewGate's “Copy Full Report” has all of it._");
  return out.join("\n") + "\n";
}

/** The whole draft, untrimmed ("Copy Full Report"). */
export function issueFullText(draft: IssueDraft): string {
  return `${draft.title}\n\n${issueBody(draft)}`;
}

const link = (newIssue: string, title: string, body: string) => `${newIssue}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;

/**
 * The new-issue link with `title` and `body` filled in, at most `max` characters: the last blocks lose lines first (the
 * diagnostics, then the stack down to its top lines) — how many stay is searched, the diagnostics' state can be long.
 */
export function issueURL(newIssue: string, draft: IssueDraft, max: number = MAX_URL_LENGTH): string {
  const d: IssueDraft = { ...draft, blocks: draft.blocks.map((b) => ({ ...b, lines: [...b.lines], trimmed: b.trimmed ?? 0 })) };
  let url = link(newIssue, d.title, issueBody(d));
  for (let i = d.blocks.length - 1; i >= 0 && url.length > max; i--) {
    const b = d.blocks[i]!;
    const all = b.lines;
    const before = b.trimmed ?? 0;
    const keep = (k: number): string => {
      b.lines = b.keepsEnd ? all.slice(all.length - k) : all.slice(0, k);
      b.trimmed = before + all.length - k;
      return link(newIssue, d.title, issueBody(d));
    };
    let lo = Math.min(b.minLines ?? 0, all.length);
    let hi = all.length;
    if (keep(lo).length <= max) {
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (keep(mid).length <= max) lo = mid;
        else hi = mid - 1;
      }
    }
    url = keep(lo);
  }
  // Still too long (very long lines): the body is cut (by code point — a lone surrogate cannot be encoded).
  let body = [...issueBody(d)];
  while (url.length > max && body.length > 0) {
    body = body.slice(0, Math.floor((body.length * 9) / 10));
    url = link(newIssue, d.title, `${body.join("")}\n…`);
  }
  return url;
}
