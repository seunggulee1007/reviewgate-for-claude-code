// MARK: guide — §79.7 / §80 on Windows: every string the guide and "ask at the code" show has its Korean (ko.extra.json →
// ko.json), in 해요체, with the contract's words (docs/PROTOCOL.md §79.7's and §80's tables) — diff and side question kept
// in English (docs/GLOSSARY.ko.md).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import ko from "./i18n/ko.json";

const files = [
  "components/guide/GuideViews.tsx",
  "components/guide/InlineAsk.tsx",
  "components/guide/useInlineDiff.tsx",
  "components/guide/useGuideDiff.tsx",
  "components/settings/GuideSettings.tsx",
  "guide.ts",
  "guideStore.ts",
  "inlineAsk.ts",
  "explainQuestions.ts",
];
const sources = files.map((f) => readFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), "utf8"));
const keys = [...new Set(sources.flatMap((s) => [...s.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)+)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string)))];
const dict = ko as Record<string, string>;

describe("the guide and ask at the code in Korean (§79.7, §80)", () => {
  it("has Korean for every string", () => {
    expect(keys.length).toBeGreaterThan(80);
    for (const k of keys) expect(dict[k], k).toMatch(/[가-힣]/);
  });

  it("uses the contract's words", () => {
    const agreed: Record<string, string> = {
      Guide: "해설",
      "Risks {0}": "위험 {0}",
      "Syntax {0}": "문법 {0}",
      "Writing the guide…": "해설 쓰는 중…",
      "Couldn't write the guide · Retry": "해설을 못 썼어요 · 다시",
      "Write the guide": "해설 쓰기",
      "Stop the guide": "해설 멈추기",
      "I know this language": "이 언어는 잘 알아요",
      "Rewrite the guide": "해설 다시 쓰기",
      "Hide the guide": "해설 숨기기",
      "Write a guide after each turn": "턴이 끝나면 자동으로 해설 쓰기",
      "Languages I know": "잘 아는 언어",
      "For languages I know:": "잘 아는 언어 파일에는:",
      "Risks only": "위험만 보기",
      "No guide": "해설 안 함",
      "Show the guide in the diff": "diff에 해설 보이기",
      "Ask here": "여기에 묻기",
      "What does this do?": "뭐 하는 코드야?",
      "Why this change?": "왜 이렇게 바꿨어?",
      "Anything risky?": "위험한 데 있어?",
      "Explain the syntax": "문법 설명해 줘",
      "Ask more": "이어서 묻기",
      "Open in panel": "패널에서 열기",
      "Asked about an earlier version": "이전 버전에 대한 질문이에요",
    };
    for (const [en, kr] of Object.entries(agreed)) expect(dict[en], en).toBe(kr);
  });

  it("speaks 해요체 (the questions to Claude as the contract words them), keeps the placeholders and the English terms, never 검토", () => {
    for (const k of keys) {
      const v = dict[k]!;
      expect(v, k).not.toMatch(/(습니다|십시오|합니다)/);
      expect(v, k).not.toMatch(/검토/);
      for (const p of k.match(/\{\d\}/g) ?? []) expect(v, k).toContain(p);
      if (/\bdiff\b/.test(k)) expect(v, k).toContain("diff");
      if (/\bside question\b/i.test(k)) expect(v.toLowerCase(), k).toContain("side question");
    }
  });
});
