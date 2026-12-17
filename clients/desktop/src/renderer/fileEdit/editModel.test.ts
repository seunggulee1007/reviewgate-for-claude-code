import { describe, expect, it } from "vitest";
import { initI18n } from "../i18n";
import { MAIN_COMPOSER_SELECTOR, MONACO_INPUT_SELECTOR, type FocusLike } from "../permissionKeys";
import { blockedText, editOffReason, isEditPress, problemOfLook, problemOfSave, sharedEnds, startLine } from "./editModel";

describe("§83 why a file cannot be edited", () => {
  it("says it in plain words, for every reason the engine names", () => {
    initI18n("ko", "win32");
    const texts = (["binary", "too_large", "not_utf8", "symlink", "read_only", "nested_repository"] as const).map(blockedText);
    expect(new Set(texts).size).toBe(6);
    for (const s of texts) expect(s).toMatch(/[가-힣]/);
    initI18n("en", "win32");
  });

  it("is off for a deleted file, a blocked one and an engine before §83 — on while it is not known yet", () => {
    expect(editOffReason({ edit: { version: "v1" } })).toBeNull();
    expect(editOffReason({ edit: null })).toBeNull();
    expect(editOffReason({ edit: undefined })).toContain("engine");
    expect(editOffReason({ edit: { blocked: "read_only" } })).toContain("read-only");
    expect(editOffReason({ deleted: true, edit: null })).toContain("deleted");
  });
});

describe("§83.2 a refused save", () => {
  it("names what is in the way", () => {
    expect(problemOfSave({ code: "file_changed_on_disk", version: "v2" }, "")).toEqual({ kind: "disk", version: "v2", refused: true, again: false });
    expect(problemOfSave({ code: "file_not_found" }, "")).toEqual({ kind: "gone" });
    expect(problemOfSave({ code: "file_not_editable", reason: "read_only" }, "")).toEqual({ kind: "blocked", reason: "read_only" });
    expect(problemOfSave({ code: "write_failed" }, "The disk is full")).toEqual({ kind: "failed", message: "The disk is full" });
  });
});

describe("§83.7 a look at the disk while editing", () => {
  const s = { version: "v1", problem: null };
  it("tells another version, once, and clears the notice when the bytes are back", () => {
    const told = problemOfLook(s, { edit: { version: "v2" } });
    expect(told).toEqual({ kind: "disk", version: "v2", refused: false, again: false });
    expect(problemOfLook({ ...s, problem: told }, { edit: { version: "v2" } })).toBe(told);
    expect(problemOfLook({ ...s, problem: told }, { edit: { version: "v1" } })).toBeNull();
  });
  it("keeps saying that a save was refused when the file changes once more", () => {
    expect(problemOfLook({ version: "v1", problem: { kind: "disk", version: "v2", refused: true, again: false } }, { edit: { version: "v3" } })).toEqual({ kind: "disk", version: "v3", refused: true, again: true });
  });
  it("says nothing of a file that grew past what opens: it can still be saved (§83.2)", () => {
    expect(problemOfLook(s, { edit: { blocked: "too_large" } })).toBeNull();
    const told = { kind: "disk" as const, version: "v2", refused: true, again: false };
    expect(problemOfLook({ version: "v1", problem: told }, { edit: { blocked: "too_large" } })).toBe(told);
  });
  it("says when the file is gone or no longer editable, and leaves a failed save's message", () => {
    expect(problemOfLook(s, { gone: true })).toEqual({ kind: "gone" });
    expect(problemOfLook(s, { edit: { blocked: "symlink" } })).toEqual({ kind: "blocked", reason: "symlink" });
    const failed = { kind: "failed" as const, message: "x" };
    expect(problemOfLook({ version: "v1", problem: failed }, { edit: { version: "v1" } })).toBe(failed);
  });
});

describe("the line Edit starts at", () => {
  const row = (i: number, line: number | null, changed = false) => ({ top: i * 20, bottom: i * 20 + 20, line, changed });
  const rows = [row(0, null), row(1, 10), row(2, 11), row(3, null, true), row(4, 12, true), row(5, 13), row(30, 90, true)];
  it("is the line the user is at while it shows, else the first changed line on screen", () => {
    const view = { top: 0, bottom: 200 };
    expect(startLine(rows, view, 13, 1)).toBe(13);
    expect(startLine(rows, view, 90, 1)).toBe(12);
    expect(startLine(rows, view, null, 1)).toBe(12);
    expect(startLine(rows, { top: 100, bottom: 200 }, null, 1)).toBe(13);
    expect(startLine([], view, 5, 7)).toBe(7);
  });
});

describe("Ctrl+E (§83)", () => {
  const key = { key: "e", code: "KeyE", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
  const el = (tagName: string, more: Partial<FocusLike> = {}): FocusLike => ({ tagName, ...more });

  it("edits from the diff, a list, a button or a read-only editor", () => {
    for (const at of [null, el("BODY"), el("BUTTON"), el("INPUT", { type: "checkbox" }), el("TEXTAREA", { matches: (s) => s === MONACO_INPUT_SELECTOR })]) expect(isEditPress(key, at)).toBe(true);
  });

  it("is the field's own where text is typed: the message box — empty too —, Go to File, a note; and while a syllable is composed", () => {
    for (const at of [el("TEXTAREA", { value: "", matches: (s) => s === MAIN_COMPOSER_SELECTOR }), el("TEXTAREA", { value: "ㅎ" }), el("INPUT", { type: "text" }), el("INPUT"), el("DIV", { isContentEditable: true })]) expect(isEditPress(key, at)).toBe(false);
    expect(isEditPress({ ...key, key: "Process", isComposing: true }, el("BODY"))).toBe(false);
  });
});

describe("the part a reload replaces", () => {
  const middle = (a: string, b: string) => {
    const { head, tail } = sharedEnds(a, b);
    expect(a.slice(0, head) + b.slice(head, b.length - tail) + a.slice(a.length - tail)).toBe(b);
    return [a.slice(head, a.length - tail), b.slice(head, b.length - tail)];
  };

  it("is what differs, nothing for the same text", () => {
    expect(middle("one\ntwo\nthree\n", "one\n2\nthree\n")).toEqual(["two", "2"]);
    expect(middle("aa", "aaa")).toEqual(["", "a"]);
    expect(middle("one\n", "one\n")).toEqual(["", ""]);
  });

  it("never cuts an emoji in two: two of them can share their first half, or their second", () => {
    expect(middle("a 😀 b", "a 😁 b")).toEqual(["😀", "😁"]); // D83D DE00 / D83D DE01
    expect(middle("a 😀 b", "a 🨀 b")).toEqual(["😀", "🨀"]); // D83D DE00 / D83E DE00
    expect(middle("😀", "😀😀")).toEqual(["", "😀"]);
    expect(middle("😀😁", "😁")).toEqual(["😀", ""]);
    expect(middle("한😀", "한")).toEqual(["😀", ""]);
  });

  it("never cuts a CRLF in two", () => {
    expect(middle("a\r\nb", "a\rb")).toEqual(["\r\n", "\r"]);
    expect(middle("a\r\nb", "a\nb")).toEqual(["\r\n", "\n"]);
    expect(middle("a\r\nb", "a\r\n\r\nb")).toEqual(["", "\r\n"]);
  });
});
