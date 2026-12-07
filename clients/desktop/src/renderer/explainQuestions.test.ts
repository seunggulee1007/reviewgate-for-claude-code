// §77: the same vectors as Core `SideQuestionsTests.buildsTheSyntaxAndSummaryQuestions` (English text; Korean comes from t()).
import { describe, expect, it } from "vitest";
import { clippedCode, languageName, summaryQuestion, syntaxQuestion } from "./explainQuestions";

describe("explain the syntax · summarize the change (§77)", () => {
  it("names the language by extension", () => {
    expect(languageName("app/jobs/sync.py")).toBe("Python");
    expect(languageName("web/App.TSX")).toBe("TypeScript (TSX)");
    expect(languageName("Makefile")).toBeNull();
    expect(languageName(".env")).toBeNull();
  });

  it("builds the syntax question: title line, language, the code fenced", () => {
    const q = syntaxQuestion("app/jobs/sync.py", 42, "\n  rows = [r for r in rows if r.ok]\n\n");
    expect(q.split("\n")[0]!.endsWith("sync.py:42")).toBe(true);
    expect(q).toContain("Python");
    expect(q.endsWith("```py\n  rows = [r for r in rows if r.ok]\n```")).toBe(true);
    const hunk = syntaxQuestion("conf/app.properties", null, null);
    expect(hunk.split("\n")[0]!.endsWith("app.properties")).toBe(true);
    expect(hunk).toContain("properties");
    expect(hunk).not.toContain("```");
    expect(syntaxQuestion("Makefile", 1, "all:")).toContain("Makefile");
    expect(syntaxQuestion("README.md", 3, "```sh\nls\n```")).toContain("~~~md\n```sh");
  });

  it("cuts long code and says so", () => {
    const long = Array.from({ length: 70 }, (_, i) => `x${i + 1} = ${i + 1}`).join("\n");
    const clipped = clippedCode(long)!;
    expect(clipped.split("\n").length).toBe(61);
    expect(clipped.endsWith("\n…")).toBe(true);
    expect(clippedCode("a".repeat(5000))!.length).toBe(4002);
    expect(clippedCode(" \n \n")).toBeNull();
  });

  it("builds the summary question", () => {
    const s = summaryQuestion("src/acme/OrderService.java");
    expect(s.split("\n")[0]!.endsWith("OrderService.java")).toBe(true);
    expect(s.split("\n").length).toBeGreaterThan(3);
  });
});
