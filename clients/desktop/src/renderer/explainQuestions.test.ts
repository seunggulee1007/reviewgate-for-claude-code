// §77: the same vectors as Core `SideQuestionsTests.buildsTheSyntaxAndSummaryQuestions` (English text; Korean comes from t()).
import { describe, expect, it } from "vitest";
import { ASK_CHIPS, askPlace, chipLabel, chipQuestion, clippedCode, languageName, summaryQuestion, syntaxQuestion } from "./explainQuestions";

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

// §80.1: the same vectors as Core `SideQuestionsTests` (English text; Korean comes from t()).
describe("ask at the code: the chips' questions (§80.1)", () => {
  const path = "src/acme/OrderService.java";
  const DOES = "Explain in a few short lines what this code does and what it is for in this change. No headings.";
  const WHY = "Why was it changed this way? Answer from this conversation when it says so; otherwise say that it is a guess. A few short lines.";
  const RISKY = "Could anything here break — a bug, lost data, security, behaviour callers rely on? Name the line for each. If nothing stands out, say so. A few short lines.";

  it("names the place: a line, a selection's lines, a hunk", () => {
    expect(askPlace(path, 42)).toBe("OrderService.java:42");
    expect(askPlace(path, 40, 52)).toBe("OrderService.java:40–52");
    expect(askPlace(path, 40, 40)).toBe("OrderService.java:40");
    expect(askPlace(path)).toBe("OrderService.java");
  });

  it("a chip's question: its first line, a blank line, its body — a line's code is not sent", () => {
    expect(chipQuestion("does", path, { line: 42, lineText: "  total += line.price();" })).toBe(`What does this do? OrderService.java:42\n\n${DOES}`);
    expect(chipQuestion("why", path, {})).toBe(`Why this change? OrderService.java\n\n${WHY}`);
    expect(chipQuestion("risky", path, { line: 7 })).toBe(`Anything risky? OrderService.java:7\n\n${RISKY}`);
  });

  it("a selection's code goes after the body, fenced as §77", () => {
    expect(chipQuestion("does", path, { line: 40, last: 52, code: "\nif (a) {\n  b();\n}\n" })).toBe(`What does this do? OrderService.java:40–52\n\n${DOES}\n\n\`\`\`java\nif (a) {\n  b();\n}\n\`\`\``);
    expect(chipQuestion("risky", "README.md", { line: 3, last: 5, code: "```sh\nls\n```" })).toBe(`Anything risky? README.md:3–5\n\n${RISKY}\n\n~~~md\n\`\`\`sh\nls\n\`\`\`\n~~~`);
  });

  it("문법 설명해 줘 is §77's syntax question unchanged: a line's code, a selection's, none for a hunk", () => {
    expect(chipQuestion("syntax", path, { line: 42, lineText: "x = y ?: z" })).toBe(syntaxQuestion(path, 42, "x = y ?: z"));
    expect(chipQuestion("syntax", path, { line: 40, last: 52, code: "a\nb", lineText: "a" })).toBe(syntaxQuestion(path, 40, "a\nb"));
    expect(chipQuestion("syntax", path, {})).toBe(syntaxQuestion(path, null, null));
  });

  it("the chips in order, named", () => {
    expect(ASK_CHIPS.map(chipLabel)).toEqual(["What does this do?", "Why this change?", "Anything risky?", "Explain the syntax"]);
  });
});
