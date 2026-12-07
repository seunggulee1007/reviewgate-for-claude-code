/**
 * §81.1: a review hunk's header names the declaration it changes (`DiffHunk.label`) — the words, the range kept / shrunk, and
 * a diff without labels (an older engine, a history / PR diff) drawn exactly as before.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DiffHunk, DiffLine, FileDiff, HunkLabel } from "@reviewgate/engine";
import { hunkHeaderParts, hunkLabelText, readHunkLabel } from "./hunkLabel";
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
    expect(html).toContain('<span class="hunk-range full">@@ -38,3 +38,4 @@</span><span class="hunk-range short">+38</span><span class="hunk-label">OrderService › cancelOrder()</span>');
    // git's context is not on the row itself any more (only in the tooltip)
    expect(html.match(/public class OrderService \{/g)).toHaveLength(1);
  });

  it("draws git's header as before without a label", () => {
    const html = render(diff());
    expect(html).toContain('<span class="text">@@ -38,3 +38,4 @@ public class OrderService {</span>');
    expect(html).not.toContain("hunk-label");
  });
});
