/**
 * §81.4: Ctrl+Alt+] / Ctrl+Alt+[ steps the diff holding the focus, else the review's; past a file's last / first change the
 * review goes on to the next / previous file of the Changes list as shown (no wrap) and lands on its first / last change.
 * A past round's, a PR's or the live diff stay in their file.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ChangedFileState } from "@reviewgate/engine";
import type { ChangeDirection, ChangeNavigator } from "./changeNav";

let focused: unknown = null;
async function load() {
  (globalThis as unknown as { document: unknown }).document = {
    documentElement: { dataset: {} },
    hasFocus: () => true,
    get activeElement() {
      return focused;
    },
  };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    setTimeout,
    clearTimeout,
    rg: { platform: "win32", send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: { type: "result", ok: true } }), onEvent: () => () => undefined },
  };
  const { useStore } = await import("./store");
  const { goToChange } = await import("./changeNavCommand");
  const { registerChangeNavigator } = await import("./changeNav");
  return { useStore, goToChange, registerChangeNavigator };
}
let m: Awaited<ReturnType<typeof load>>;
beforeAll(async () => {
  m = await load();
});

const file = (path: string): ChangedFileState => ({ path, oldPath: null, status: "M", added: 1, deleted: 0, isBinary: false, tools: ["Edit"], toolUseIds: [], state: "pending", noteCount: 0, origin: "tool" });

/** A view that steps `blocks` changes of `path` (then says it is past its end) and logs what it does. */
function view(path: string, blocks: number, log: string[], root: { contains(n: unknown): boolean } | null = null): ChangeNavigator {
  let at = -1;
  return {
    path: () => path,
    root: () => root as HTMLElement | null,
    step(dir: ChangeDirection) {
      const next = dir === "next" ? at + 1 : at - 1;
      if (next < 0 || next >= blocks) return false;
      at = next;
      log.push(`${path} #${at}`);
      return true;
    },
    enter(dir: ChangeDirection) {
      at = dir === "next" ? 0 : blocks - 1;
      log.push(`${path} enter ${dir}`);
      return true;
    },
  };
}

const offs: (() => void)[] = [];
beforeEach(() => {
  focused = null;
  const s = m.useStore.getState();
  m.useStore.setState({ tab: "changes", historyView: null, liveView: null, riskFirst: false, selectedPath: "src/a.ts", state: { ...s.state, changedFiles: [file("src/a.ts"), file("src/b.ts"), file("src/c.ts")] } });
});
afterEach(() => {
  while (offs.length) offs.pop()!();
});

describe("Next / Previous Change (§81.4)", () => {
  it("steps the review's file, then goes on to the next file of the list and lands on its first change", () => {
    const log: string[] = [];
    offs.push(m.registerChangeNavigator(view("src/a.ts", 2, log)));
    expect(m.goToChange("next")).toBe(true);
    expect(m.goToChange("next")).toBe(true);
    expect(log).toEqual(["src/a.ts #0", "src/a.ts #1"]);
    expect(m.goToChange("next")).toBe(true);
    expect(m.useStore.getState().selectedPath).toBe("src/b.ts");
    // b's view shows: it lands on its first change
    offs.push(m.registerChangeNavigator(view("src/b.ts", 3, log)));
    expect(log.at(-1)).toBe("src/b.ts enter next");
  });

  it("Previous before the first change of the first file stops (no wrap)", () => {
    const log: string[] = [];
    offs.push(m.registerChangeNavigator(view("src/a.ts", 2, log)));
    expect(m.goToChange("previous")).toBe(false);
    expect(m.useStore.getState().selectedPath).toBe("src/a.ts");
  });

  it("Previous past the first change enters the file before at its last change", () => {
    const log: string[] = [];
    m.useStore.setState({ selectedPath: "src/c.ts" });
    offs.push(m.registerChangeNavigator(view("src/c.ts", 1, log)));
    expect(m.goToChange("previous")).toBe(true);
    expect(m.useStore.getState().selectedPath).toBe("src/b.ts");
    offs.push(m.registerChangeNavigator(view("src/b.ts", 3, log)));
    expect(log).toEqual(["src/b.ts enter previous"]);
  });

  it("the view holding the focus steps; a past round's diff stays in its file", () => {
    const log: string[] = [];
    const el = {};
    offs.push(m.registerChangeNavigator(view("src/a.ts", 1, log)));
    offs.push(m.registerChangeNavigator(view("src/a.ts", 1, log, { contains: (n) => n === el })));
    m.useStore.setState({ historyView: { path: "src/a.ts" } as never });
    focused = el;
    expect(m.goToChange("next")).toBe(true);
    expect(m.goToChange("next")).toBe(false);
    expect(m.useStore.getState().selectedPath).toBe("src/a.ts");
    expect(log).toEqual(["src/a.ts #0"]);
  });

  it("no diff on screen: nothing", () => {
    expect(m.goToChange("next")).toBe(false);
  });
});
