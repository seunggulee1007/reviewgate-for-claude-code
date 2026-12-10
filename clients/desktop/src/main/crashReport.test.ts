import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CRASH_RECORD,
  crashHeadline,
  crashIssueDraft,
  errorRecord,
  goneRecord,
  isCrashReason,
  issueBody,
  issueFullText,
  issueURL,
  MAX_URL_LENGTH,
  redactCrash,
  takeCrash,
  writeCrashRecord,
} from "./crashReport.js";

// MARK: crash-report — the last run's crash (the Mac's CrashReportTests): the record written before exit, the dump seen at
// launch, masking, and the prefilled issue link under 7,000 characters.
const home = "C:\\Users\\dev";
const NEW_ISSUE = "https://github.com/example/repo/issues/new";
const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "rg-crash-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("redactCrash", () => {
  it("masks any user's folder, ids and secrets on top of the log rules", () => {
    expect(redactCrash("at C:\\Users\\dev\\AppData\\x.js and c:/users/other/y", home, "win32")).toBe("at ~\\AppData\\x.js and ~/y");
    expect(redactCrash('{"p":"C:\\\\Users\\\\someone\\\\x"}', home, "win32")).toBe('{"p":"~\\\\x"}');
    expect(redactCrash("/Users/someone/a and /Users/Shared/b", home, "win32")).toBe("~/a and /Users/Shared/b");
    expect(redactCrash("session 123e4567-e89b-12d3-a456-426614174000 token=abc", home, "win32")).toBe("session <id> token=***");
  });
});

describe("the crash record", () => {
  it("is written masked before exit and offered once at the next launch", () => {
    const dir = temp();
    const err = new TypeError("cannot read x of undefined at C:\\Users\\dev\\work\\acme");
    err.stack = `${err.name}: ${err.message}\n    at open (C:\\Users\\dev\\AppData\\Local\\Programs\\ReviewGate\\resources\\app.asar\\dist\\main\\main.mjs:12:3)`;
    writeCrashRecord(dir, errorRecord("uncaughtException", err, "0.6.2", "win32 x64", new Date(), home));
    const written = readFileSync(join(dir, CRASH_RECORD), "utf8");
    expect(written).not.toContain("Users\\\\dev");
    const crash = takeCrash({ dir, dumps: join(dir, "Crashpad"), version: "0.6.2", platform: "win32 x64" });
    expect(crash?.kind).toBe("uncaughtException");
    expect(crash?.message).toBe("TypeError: cannot read x of undefined at ~\\work\\acme");
    expect(crash?.lines).toEqual(["at open (~\\AppData\\Local\\Programs\\ReviewGate\\resources\\app.asar\\dist\\main\\main.mjs:12:3)"]);
    expect(existsSync(join(dir, CRASH_RECORD))).toBe(false);
    expect(takeCrash({ dir, dumps: join(dir, "Crashpad"), version: "0.6.2", platform: "win32 x64" })).toBeNull();
  });

  it("counts a process gone unless it exited cleanly or was killed", () => {
    expect(isCrashReason("crashed")).toBe(true);
    expect(isCrashReason("oom")).toBe(true);
    expect(isCrashReason("clean-exit")).toBe(false);
    expect(isCrashReason("killed")).toBe(false);
    const r = goneRecord("render-process-gone", { reason: "crashed", exitCode: 5, process: "renderer" }, "0.6.2", "win32 x64");
    expect(crashHeadline(r)).toBe("render-process-gone (crashed, exit 5)");
  });

  it("offers a minidump newer than the last one seen when there is no record, once", () => {
    const dir = temp();
    const dumps = join(dir, "Crashpad", "reports");
    mkdirSync(dumps, { recursive: true });
    const now = Date.now();
    const old = join(dumps, "old.dmp");
    writeFileSync(old, "x");
    utimesSync(old, new Date(now - 10 * 24 * 3600 * 1000), new Date(now - 10 * 24 * 3600 * 1000));
    // Only a dump too old: nothing, but it is seen.
    expect(takeCrash({ dir, dumps: join(dir, "Crashpad"), version: "0.6.2", platform: "win32 x64", now })).toBeNull();
    const fresh = join(dumps, "fresh.dmp");
    writeFileSync(fresh, "x");
    utimesSync(fresh, new Date(now - 60_000), new Date(now - 60_000));
    const crash = takeCrash({ dir, dumps: join(dir, "Crashpad"), version: "0.6.2", platform: "win32 x64", now });
    expect(crash).toMatchObject({ kind: "native", lines: ["minidump: fresh.dmp"] });
    expect(crashHeadline(crash!)).toBe("native crash");
    expect(takeCrash({ dir, dumps: join(dir, "Crashpad"), version: "0.6.2", platform: "win32 x64", now })).toBeNull();
  });

  it("a record wins over its own dump, which is then seen too", () => {
    const dir = temp();
    const dumps = join(dir, "Crashpad");
    mkdirSync(dumps, { recursive: true });
    writeFileSync(join(dumps, "renderer.dmp"), "x");
    writeCrashRecord(dir, goneRecord("render-process-gone", { reason: "crashed", exitCode: 5, process: "renderer" }, "0.6.2", "win32 x64"));
    expect(takeCrash({ dir, dumps, version: "0.6.2", platform: "win32 x64" })?.kind).toBe("render-process-gone");
    expect(takeCrash({ dir, dumps, version: "0.6.2", platform: "win32 x64" })).toBeNull();
  });

  it("ignores a record that is not one", () => {
    const dir = temp();
    writeFileSync(join(dir, CRASH_RECORD), "{ nope");
    expect(takeCrash({ dir, dumps: join(dir, "none"), version: "0.6.2", platform: "win32 x64" })).toBeNull();
  });
});

describe("the prefilled issue", () => {
  const record = errorRecord("uncaughtException", Object.assign(new Error("boom"), { stack: "Error: boom\n" + Array.from({ length: 60 }, (_, i) => `    at frame${i} (C:\\Users\\dev\\x.js:${i}:1)`).join("\n") }), "0.6.2", "win32 x64", new Date("2026-12-01T10:00:00Z"), home);
  const diagnostics = (lines: number) => JSON.stringify({ app: "ReviewGate 0.6.2", logDir: "C:\\Users\\dev\\AppData\\Roaming\\ReviewGate\\logs", state: Array.from({ length: lines }, (_, i) => `entry ${i} C:\\Users\\dev\\work\\acme`) }, null, 2);

  it("carries the title and body, masked, in the link", () => {
    const draft = crashIssueDraft(record, diagnostics(3), home);
    expect(draft.title).toBe("Crash: uncaughtException: Error: boom — ReviewGate 0.6.2");
    const url = new URL(issueURL(NEW_ISSUE, draft));
    expect(url.searchParams.get("title")).toBe(draft.title);
    const body = url.searchParams.get("body")!;
    expect(body).toBe(issueBody(draft));
    expect(body).toContain("- kind: uncaughtException");
    expect(body).toContain("at frame0 (~\\x.js:0:1)");
    expect(body).not.toContain("Users\\dev");
    expect(body).not.toContain("Trimmed");
  });

  it("stays under 7,000 characters: the diagnostics go first, the top of the stack stays", () => {
    const draft = crashIssueDraft(record, diagnostics(5000), home);
    const href = issueURL(NEW_ISSUE, draft);
    expect(href.length).toBeLessThanOrEqual(MAX_URL_LENGTH);
    const body = new URL(href).searchParams.get("body")!;
    expect(body).toContain("at frame0 ");
    expect(body).toContain("Trimmed to fit the link");
    expect(issueFullText(draft)).toContain("entry 4999");
  });

  it("cuts a body of one endless line too", () => {
    const draft = crashIssueDraft({ ...record, lines: ["한".repeat(20_000)] }, "", home);
    expect(issueURL(NEW_ISSUE, draft).length).toBeLessThanOrEqual(MAX_URL_LENGTH);
  });
});
