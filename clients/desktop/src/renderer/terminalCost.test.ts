// §57.13 / §57.17 on Windows (as the Mac's TerminalCostButton): the terminal chat's strip shows Claude Code's cost so far
// and the context used from its status line; a click shows the model, the numbers and the reviewed turns' cost.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TerminalStatus } from "@reviewgate/engine";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ko from "./i18n/ko.json";

const status = (p: Partial<TerminalStatus> = {}): TerminalStatus => ({ costUsd: 0.1234, model: "claude-acme-test", modelName: "Acme", contextTokens: 68000, contextWindow: 200000, at: "", ...p });

async function load() {
  (globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, hasFocus: () => true };
  (globalThis as unknown as { window: unknown }).window = {
    matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }),
    rg: { send: () => undefined, onEvent: () => () => undefined, platform: "win32", sep: "\\" },
  };
  return { cost: await import("./terminalCost"), view: await import("./components/terminal/TerminalCostButton") };
}

describe("the terminal chat's cost (§57.13)", () => {
  it("cost and context in the strip's words, as the Mac rounds them; nothing without either", async () => {
    const { cost } = await load();
    expect(cost.contextPercent(status())).toBe(34);
    expect(cost.contextPercent(status({ contextTokens: 250000 }))).toBe(100);
    expect(cost.contextPercent(status({ contextWindow: 0 }))).toBeNull();
    expect(cost.terminalCostLabel(status())).toBe("$0.12 · 34%");
    expect(cost.terminalCostLabel(status({ contextTokens: null }))).toBe("$0.12");
    expect(cost.terminalCostLabel(status({ costUsd: null }))).toBe("34%");
    expect(cost.terminalCostLabel(status({ costUsd: null, contextWindow: null }))).toBeNull();
    expect(cost.terminalCostAccessible(status())).toBe("Cost so far $0.12, 34 percent of the context used");
  });

  it("the strip's button says where the numbers come from; none before the status names any", async () => {
    const { view } = await load();
    const html = renderToStaticMarkup(createElement(view.TerminalCostButton, { status: status() }));
    expect(html).toContain('data-testid="Terminal chat cost"');
    expect(html).toContain("$0.12 · 34%");
    expect(html).toContain("from its status line — click for details");
    expect(html).toContain('aria-label="Cost so far $0.12, 34 percent of the context used"');
    expect(renderToStaticMarkup(createElement(view.TerminalCostButton, { status: status({ costUsd: null, contextTokens: null }) }))).toBe("");
  });

  it("every word of it has its Korean (the Mac's keys)", () => {
    const src = ["terminalCost.ts", "components/terminal/TerminalCostButton.tsx"].map((f) => readFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), "utf8")).join("\n");
    const keys = [...src.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)+)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
    expect(keys.length).toBeGreaterThanOrEqual(9);
    for (const k of keys) expect((ko as Record<string, string>)[k], k).toMatch(/[가-힣]/);
  });
});
