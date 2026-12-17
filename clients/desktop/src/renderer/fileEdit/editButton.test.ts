// §83 — the review's Edit button: what it says about a file, and when it asks the engine (a `project_file` reads the whole file).
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangedFileState, EngineCommand, ProjectFileEdit } from "@reviewgate/engine";

// What mounting does runs while rendering here: there is no DOM to mount in.
vi.mock("react", async (real) => ({ ...(await real<object>()), useEffect: (f: () => void) => void f() }));

/** What the button does when the pointer or the focus comes to it, as last drawn. */
let near: { onPointerEnter(): void; onFocus(): void };
vi.mock("react/jsx-dev-runtime", async (real) => {
  const jsx = await real<{ jsxDEV(...a: unknown[]): unknown }>();
  return {
    ...jsx,
    jsxDEV: (type: unknown, props: { className?: string }, ...rest: unknown[]) => {
      if (type === "span" && props.className === "edit-button") near = props as unknown as typeof near;
      return jsx.jsxDEV(type, props, ...rest);
    },
  };
});

let found: ProjectFileEdit = { blocked: "symlink" };
const sent: EngineCommand[] = [];
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32", request: async () => ({}), requestDetailed: async (cmd: EngineCommand) => (sent.push(cmd), { ok: true, reply: { edit: found } }) } };
(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };

const { useStore } = await import("../store");
type ReviewDiff = NonNullable<ReturnType<typeof useStore.getState>["selectedDiff"]>;
const { EditProjectFile, EditReviewFile, editHereItem } = await import("./EditButton");
const { askEditable, useFileEdit } = await import("./editStore");

const file = (path: string, status = "M") => ({ path, status, state: "pending", added: 1, deleted: 0, blob: "b1" }) as unknown as ChangedFileState;
const draw = (el: ReactElement) => {
  for (const store of [useStore, useFileEdit]) Object.assign(store.getInitialState(), store.getState()); // what a server render reads
  return renderToStaticMarkup(el);
};
const shown = (f: ChangedFileState) => draw(createElement(EditReviewFile, { file: f, line: 1 }));
const tick = () => new Promise((r) => setTimeout(r, 0));
const diffOf = (path: string, isBinary: boolean): ReviewDiff => ({ oldPath: path, newPath: path, isBinary, hunks: [], truncated: false });

beforeEach(() => {
  sent.length = 0;
  found = { blocked: "symlink" };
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

  it("asks again about a read-only file — the user may have made it writable —, and about no other", async () => {
    shown(file("a.ts"));
    near.onPointerEnter();
    await tick();
    shown(file("a.ts"));
    near.onFocus();
    expect(sent).toHaveLength(1); // a link stays one for this content

    useFileEdit.setState({ known: null });
    found = { blocked: "read_only" };
    shown(file("a.ts"));
    near.onPointerEnter();
    await tick();
    expect(shown(file("a.ts"))).toContain("aria-disabled");
    expect(editHereItem("a.ts", 1)[0]).toMatchObject({ disabled: false }); // it asks when it is chosen
    useStore.setState((s) => ({ state: { ...s.state, changedFiles: [file("a.ts"), file("gone.ts", "D")] } }));
    expect(editHereItem("gone.ts", 1)[0]).toMatchObject({ disabled: true }); // another file's reason
    found = { version: "v1" };
    near.onFocus();
    expect(shown(file("a.ts"))).toContain("aria-disabled"); // until the answer is there
    await tick();
    expect(shown(file("a.ts"))).not.toContain("aria-disabled");
  });

  it("asks again in the project file view too", async () => {
    const view = () => draw(createElement(EditProjectFile, { path: "b.ts", edit: { blocked: "read_only" }, line: 1 }));
    expect(view()).toContain("aria-disabled");
    found = { version: "v1" };
    near.onPointerEnter();
    await tick();
    expect(view()).not.toContain("aria-disabled");
  });
});
