/**
 * §81.1: a review hunk's header names the declaration it changes (`DiffHunk.label`) — the words, the range kept / shrunk, and
 * a diff without labels (an older engine, a history / PR diff) drawn exactly as before.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiffHunk, DiffLine, FileDiff, HunkLabel } from "@reviewgate/engine";
import { hunkHeaderParts, hunkLabelParts, hunkLabelText, readHunkLabel } from "./hunkLabel";
import { UnifiedDiff } from "./components/UnifiedDiff";

describe("the label's words (§81.1)", () => {
  it("names a member inside its type, a call with () — the Mac's form", () => {
    expect(hunkLabelText({ name: "cancelOrder", kind: "method", container: "OrderService", line: 42 })).toBe("OrderService › cancelOrder()");
    expect(hunkLabelText({ name: "refund", kind: "function", line: 7 })).toBe("refund()");
    expect(hunkLabelText({ name: "OrderService", kind: "constructor", container: "OrderService", line: 12 })).toBe("OrderService › OrderService()");
    // a field, a type, a constant: no ()
    expect(hunkLabelText({ name: "repository", kind: "field", container: "OrderService", line: 20 })).toBe("OrderService › repository");
    expect(hunkLabelText({ name: "OrderService", kind: "class", line: 9 })).toBe("OrderService");
  });

  it("says a hunk adds or removes the declaration, and how many others it touches", () => {
    expect(hunkLabelText({ name: "cancelPending", kind: "method", container: "OrderService", line: 60, change: "added" })).toBe("OrderService › cancelPending() · New");
    expect(hunkLabelText({ name: "legacyCancel", kind: "method", container: "OrderService", line: 88, side: "old", change: "removed" })).toBe("OrderService › legacyCancel() · Removed");
    expect(hunkLabelText({ name: "cancelOrder", kind: "method", container: "OrderService", line: 42, more: 1 })).toBe("OrderService › cancelOrder() +1 more");
    expect(hunkLabelText({ name: "cancelPending", kind: "method", line: 60, change: "added", more: 2 })).toBe("cancelPending() · New +2 more");
  });

  it("reads the wire leniently: junk is no label, an unknown kind still names it, odd extras are dropped", () => {
    expect(readHunkLabel(undefined)).toBeNull();
    expect(readHunkLabel({ kind: "method", line: 3 })).toBeNull();
    expect(readHunkLabel({ name: "  ", kind: "method", line: 3 })).toBeNull();
    expect(readHunkLabel({ name: "render", kind: "widget", line: 3 })).toEqual({ name: "render", kind: "widget", line: 3 });
    expect(readHunkLabel({ name: "a", kind: "method", line: 3, more: 0, change: "moved", container: "" })).toEqual({ name: "a", kind: "method", line: 3 });
    expect(readHunkLabel({ name: "a", kind: "method", line: 3, side: "old", change: "removed", more: 2, container: "C" })).toEqual({ name: "a", kind: "method", line: 3, side: "old", change: "removed", more: 2, container: "C" });
  });

  it("comes in the pieces a narrow row gives way in — container, then the words after the name, the name last; joined, the words", async () => {
    const labels: HunkLabel[] = [
      { name: "cancelPending", kind: "method", container: "OrderService", line: 60, change: "added", more: 2 },
      { name: "cancelOrder", kind: "method", container: "OrderService", line: 42 },
      { name: "refund", kind: "function", line: 7, more: 1 },
    ];
    expect(hunkLabelParts(labels[0]!)).toEqual({ before: "", container: "OrderService › ", name: "cancelPending()", after: " · New +2 more" });
    expect(hunkLabelParts(labels[1]!)).toEqual({ before: "", container: "OrderService › ", name: "cancelOrder()", after: "" });
    expect(hunkLabelParts(labels[2]!)).toEqual({ before: "", container: "", name: "refund()", after: " +1 more" });
    const joined = (l: HunkLabel) => Object.values(hunkLabelParts(l)).join("");
    for (const l of labels) expect(joined(l)).toBe(hunkLabelText(l));
    // the Korean words too ("{0} · 새로 추가", "{0} 외 {1}개")
    const { initI18n } = await import("./i18n");
    initI18n("ko", "win32");
    try {
      expect(hunkLabelParts(labels[0]!)).toEqual({ before: "", container: "OrderService › ", name: "cancelPending()", after: " · 새로 추가 외 2개" });
      for (const l of labels) expect(joined(l)).toBe(hunkLabelText(l));
    } finally {
      initI18n("en", "win32");
    }
  });

  it("splits git's header into its range, the new start line and git's own context", () => {
    expect(hunkHeaderParts("@@ -38,7 +38,9 @@ public class OrderService {")).toEqual({ range: "@@ -38,7 +38,9 @@", short: "+38", context: "public class OrderService {" });
    expect(hunkHeaderParts("@@ -1 +1,2 @@")).toEqual({ range: "@@ -1 +1,2 @@", short: "+1", context: "" });
    expect(hunkHeaderParts("not a header")).toEqual({ range: "not a header", short: null, context: "" });
  });
});

describe("the hunk header row (§81.1)", () => {
  const diff = (label?: HunkLabel): FileDiff => {
    const header = "@@ -38,3 +38,4 @@ public class OrderService {";
    const lines: DiffLine[] = [
      { id: 0, kind: "hunkHeader", oldNo: null, newNo: null, text: header },
      { id: 1, kind: "context", oldNo: 38, newNo: 38, text: "  public void cancelOrder(long id) {" },
      { id: 2, kind: "add", oldNo: null, newNo: 39, text: "    stock.restore(id);" },
    ];
    const hunk: DiffHunk = { id: 0, header, lines, ...(label ? { label } : {}) };
    return { oldPath: "src/OrderService.java", newPath: "src/OrderService.java", isBinary: false, hunks: [hunk] };
  };
  const render = (d: FileDiff) => renderToStaticMarkup(createElement(UnifiedDiff, { diff: d }));

  it("shows the declaration in place of git's context, both ranges for the CSS to pick, git's line as the tooltip", () => {
    const html = render(diff({ name: "cancelOrder", kind: "method", container: "OrderService", line: 38 }));
    expect(html).toContain('title="@@ -38,3 +38,4 @@ public class OrderService {"');
    expect(html).toContain(
      '<span class="hunk-range full">@@ -38,3 +38,4 @@</span><span class="hunk-range short">+38</span><span class="hunk-label"><span class="hunk-label-in">OrderService › </span><span class="hunk-label-name">cancelOrder()</span></span>',
    );
    // the words after the name are a piece of their own (they give way before the name)
    expect(render(diff({ name: "cancelPending", kind: "method", container: "OrderService", line: 38, change: "added" }))).toContain('<span class="hunk-label-name">cancelPending()</span><span class="hunk-label-more"> · New</span></span>');
    // git's context is not on the row itself any more (only in the tooltip)
    expect(html.match(/public class OrderService \{/g)).toHaveLength(1);
  });

  it("draws git's header as before without a label", () => {
    const html = render(diff());
    expect(html).toContain('<span class="text">@@ -38,3 +38,4 @@ public class OrderService {</span>');
    expect(html).not.toContain("hunk-label");
  });
});
