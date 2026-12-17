// docs/PROTOCOL.md §56.5: what a typed built-in does with the window's screens — as the Mac's ComposerSlashHooks.
import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "./i18n";

// The store needs the preload bridge; nothing here asks the engine.
async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { setSettings: async (patch: unknown) => patch, onEvent: () => () => undefined, platform: "win32" },
  };
  const { useStore } = await import("./store");
  const { useNav } = await import("./nav/navStore");
  const { runSlashAppCommand, useSlashUi } = await import("./slashAppRun");
  return { useStore, useNav, useSlashUi, run: runSlashAppCommand };
}

beforeAll(() => initI18n("en", "win32"));

describe("runSlashAppCommand", () => {
  it("/diff opens the diff pane on the current review and never closes it", async () => {
    const { useStore, useNav, run } = await load();
    const collapsed = () => useStore.getState().ui.diffCollapsed;
    useStore.setState({ tab: "history" });
    useNav.setState({ file: { path: "src/a.ts", line: 1, column: 1, seq: 1, data: null, error: null } });
    expect(collapsed()).toBeUndefined(); // nothing to review: collapsed by itself
    expect(run({ kind: "diff" }, () => undefined)).toBeNull();
    expect(collapsed()).toBe(false);
    expect(useStore.getState().tab).toBe("changes");
    expect(useNav.getState().file).toBeNull();
    run({ kind: "diff" }, () => undefined); // open already: stays
    expect(collapsed()).toBe(false);
    useStore.getState().setUI({ diffCollapsed: true }); // closed by the user
    run({ kind: "diff" }, () => undefined);
    expect(collapsed()).toBe(false);
  });

  it("/plan open opens the plan that waits; without one it says so", async () => {
    const { useStore, useSlashUi, run } = await load();
    expect(run({ kind: "openPlan" }, () => undefined)).toEqual({ notice: "There is no plan to open in this chat" });
    expect(useSlashUi.getState().plan).toBe(0);
    const { state } = useStore.getState();
    useStore.setState({ state: { ...state, session: { ...state.session, pendingPlan: { path: null, plan: "1. OAuth", at: "" } } } });
    expect(run({ kind: "openPlan" }, () => undefined)).toBeNull();
    expect(useSlashUi.getState().plan).toBe(1);
    useStore.setState({ state });
  });

  it("/skills opens the applied extensions at the skills, /memory at the top", async () => {
    const { useStore, run } = await load();
    expect(run({ kind: "skills" }, () => undefined)).toBeNull();
    expect(useStore.getState().dialog).toEqual({ kind: "extensions", section: "skills" });
    expect(run({ kind: "memory" }, () => undefined)).toBeNull();
    expect(useStore.getState().dialog).toEqual({ kind: "extensions" });
  });
});
