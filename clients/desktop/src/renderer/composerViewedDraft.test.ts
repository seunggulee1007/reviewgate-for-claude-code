/**
 * The message box new on screen while another chat is shown read-only (§39.2: the PRs tab and back): it starts with the
 * shown chat's draft, not the running chat's — that one would be kept and saved over the other's.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReviewState } from "@reviewgate/engine";
import { projectRootHash } from "../shared/hash";
import { initI18n } from "./i18n";
import { saveDraft, type KeepStorage } from "./sessionKeep";
import { chatDraftKey } from "./workSafety";

const ROOT = "/work/acme";
const kept = new Map<string, string>();
const storage: KeepStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) };

async function load() {
  Object.assign(globalThis, {
    document: { documentElement: { dataset: {} }, hasFocus: () => true },
    window: {
      localStorage: storage,
      innerHeight: 600,
      matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
      rg: { send: () => undefined, request: async () => ({}), requestDetailed: async () => ({ ok: true, reply: { type: "result", ok: true } }), setUI: async () => undefined, onEvent: () => () => undefined, platform: "win32", sep: "\\" },
    },
    localStorage: storage,
  });
  return { ...(await import("./store")), ...(await import("./viewedChat")), ...(await import("./components/chat/Composer")) };
}
let m: Awaited<ReturnType<typeof load>>;

/** The box's text as it is first drawn. */
function firstDraft(viewed: string | null): string {
  const s = m.useStore.getState().state;
  const chat = (id: string) => ({ id, title: id, createdAt: "", updatedAt: "" });
  m.useStore.setState({ state: { ...s, project: { path: ROOT, root: ROOT, name: "acme", branch: "main", remoteURL: null }, sessions: { ...s.sessions, currentId: "a", list: [chat("a"), chat("b")], openTabIds: ["a", "b"] } } as unknown as ReviewState });
  m.useViewedChat.setState({ chat: viewed === null ? null : { id: viewed, liveId: "a", items: [], start: 0, oldestAt: null, loading: false, error: null } });
  // Server rendering reads the stores' initial state: it is the current one for the render.
  Object.assign(m.useStore.getInitialState(), m.useStore.getState());
  Object.assign(m.useViewedChat.getInitialState(), m.useViewedChat.getState());
  const html = renderToStaticMarkup(createElement(m.Composer));
  return /<textarea[^>]*data-testid="Composer input"[^>]*>([^<]*)<\/textarea>/.exec(html)?.[1] ?? "no box";
}

describe("the message box's first draft", () => {
  beforeAll(async () => {
    initI18n("en", "win32");
    m = await load();
  });
  beforeEach(() => {
    kept.clear();
    saveDraft(storage, chatDraftKey(projectRootHash(ROOT), "a"), "text of a");
    saveDraft(storage, chatDraftKey(projectRootHash(ROOT), "b"), "text of b");
  });

  it("is the running chat's", () => expect(firstDraft(null)).toBe("text of a"));
  it("is the chat's that is shown read-only", () => expect(firstDraft("b")).toBe("text of b"));
  it("is empty when the shown chat has none, not the running chat's", () => {
    saveDraft(storage, chatDraftKey(projectRootHash(ROOT), "b"), "");
    expect(firstDraft("b")).toBe("");
  });
});
