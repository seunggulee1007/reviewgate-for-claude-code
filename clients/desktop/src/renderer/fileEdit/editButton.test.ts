// §83 — the review's Edit button: what it says about a file, and when it asks the engine (a `project_file` reads the whole file).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangedFileState, EngineCommand } from "@reviewgate/engine";

// What mounting does runs while rendering here: there is no DOM to mount in.
vi.mock("react", async (real) => ({ ...(await real<object>()), useEffect: (f: () => void) => void f() }));

const sent: EngineCommand[] = [];
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32", request: async () => ({}), requestDetailed: async (cmd: EngineCommand) => (sent.push(cmd), { ok: true, reply: { edit: { blocked: "symlink" } } }) } };
(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };

const { useStore } = await import("../store");
type ReviewDiff = NonNullable<ReturnType<typeof useStore.getState>["selectedDiff"]>;
const { EditReviewFile, editHereItem } = await import("./EditButton");
const { askEditable, useFileEdit } = await import("./editStore");

const file = (path: string, status = "M") => ({ path, status, state: "pending", added: 1, deleted: 0, blob: "b1" }) as unknown as ChangedFileState;
const shown = (f: ChangedFileState) => {
  for (const store of [useStore, useFileEdit]) Object.assign(store.getInitialState(), store.getState()); // what a server render reads
  return renderToStaticMarkup(createElement(EditReviewFile, { file: f, line: 1 }));
};
const diffOf = (path: string, isBinary: boolean): ReviewDiff => ({ oldPath: path, newPath: path, isBinary, hunks: [], truncated: false });

beforeEach(() => {
  sent.length = 0;
  useFileEdit.setState({ known: null });
  useStore.setState((s) => ({ selectedDiff: null, state: { ...s.state, changedFiles: [file("a.ts"), file("logo.bin")] } }));
});

describe("the review's Edit button", () => {
  it("asks nothing while files are only looked at", () => {
    expect(shown(file("a.ts"))).not.toContain("aria-disabled");
    expect(sent).toEqual([]);
  });

  it("knows a deleted and a binary file without asking — the line menu too", () => {
    expect(shown(file("a.ts", "D"))).toContain("aria-disabled");
    useStore.setState({ selectedDiff: diffOf("logo.bin", true) });
    const html = shown(file("logo.bin"));
    expect(html).toContain("aria-disabled");
    expect(html).toMatch(/binary|바이너리/);
    expect(editHereItem("logo.bin", 1)[0]).toMatchObject({ disabled: true });
    expect(shown(file("a.ts"))).not.toContain("aria-disabled"); // another file's diff
    expect(sent).toEqual([]);
  });

  it("says what was found once it was asked", async () => {
    askEditable("a.ts", "\u0000a.ts\u0000b1");
    await new Promise((r) => setTimeout(r, 0));
    expect(shown(file("a.ts"))).toContain("aria-disabled");
  });
});
