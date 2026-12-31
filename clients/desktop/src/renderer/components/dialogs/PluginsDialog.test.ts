// §72.3: the plugin confirmation's focused button. An install runs the plugin's hooks and MCP servers as you, so it opens
// on Cancel with no default for Ctrl+Enter (a second Return after "/plugin install x" never installs it); an uninstall or a
// marketplace's remove deletes files, so it opens on Cancel with a red button (§55.10); a marketplace's add keeps its
// action focused, as before. (That the focus lands there is checked in a real Chromium by the plugins-install and plugins-uninstall shots.)
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PluginAction } from "@reviewgate/engine";

// The dialog's module reads the store, which reads the page's theme and settings when it loads.
(globalThis as unknown as { document: unknown }).document = { documentElement: { dataset: {} }, addEventListener: () => undefined };
(globalThis as unknown as { window: unknown }).window = { matchMedia: () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }), rg: { platform: "win32" } };
const { ConfirmPlugin } = await import("./PluginsDialog");

const confirm = (action: PluginAction) =>
  renderToStaticMarkup(createElement(ConfirmPlugin, { pending: { action, target: "deploy@acme-market" }, hasProject: true, onCancel: () => undefined, onGo: () => undefined }));

/** Each button's opening tag, by its test id. */
const button = (html: string, testId: string) => new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? "";

describe("the plugin confirmation's focused button", () => {
  it("install: Cancel; 설치 stays blue and is no default", () => {
    const html = confirm("install");
    expect(button(html, "Plugins confirm cancel")).toContain("autofocus");
    expect(button(html, "Plugins confirm go")).not.toContain("autofocus");
    expect(button(html, "Plugins confirm go")).toContain('class="primary"');
    expect(button(html, "Plugins confirm go")).toContain("data-no-default");
  });

  it("uninstall and a marketplace's remove delete files: Cancel, the button red", () => {
    for (const action of ["uninstall", "marketplace_remove"] as const) {
      const html = confirm(action);
      expect(button(html, "Plugins confirm cancel")).toContain("autofocus");
      expect(button(html, "Plugins confirm go")).not.toContain("autofocus");
      expect(button(html, "Plugins confirm go")).toContain('class="danger"');
      expect(button(html, "Plugins confirm go")).not.toContain("data-no-default");
    }
  });

  it("a marketplace's add: its action, as before", () => {
    const html = confirm("marketplace_add");
    expect(button(html, "Plugins confirm go")).toContain("autofocus");
    expect(button(html, "Plugins confirm go")).toContain('class="primary"');
    expect(button(html, "Plugins confirm go")).not.toContain("data-no-default");
    expect(button(html, "Plugins confirm cancel")).not.toContain("autofocus");
  });
});
