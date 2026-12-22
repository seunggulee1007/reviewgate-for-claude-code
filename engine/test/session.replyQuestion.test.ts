import { describe, expect, it } from "vitest";
import { REPLY_QUESTION_MAX_CHARS, replyQuestion } from "../src/session/replyQuestion.js";

describe("replyQuestion (docs/PROTOCOL.md §58.1)", () => {
  it("a Korean reply that ends by asking: its last sentence", () => {
    expect(replyQuestion("파일 3개를 고쳤어요.\n\nA 묶음과 B 묶음으로 나눌 수 있어요. A 묶음으로 묶어서 진행해도 될까요?")).toBe("A 묶음으로 묶어서 진행해도 될까요?");
  });

  it("an English one, full-width ？, emphasis, a list mark and trailing blank lines", () => {
    expect(replyQuestion("Done with the parser. Should I also update the tests?\n\n")).toBe("Should I also update the tests?");
    expect(replyQuestion("두 가지 방법이 있어요.\n\n**어느 쪽으로 할까요？**")).toBe("어느 쪽으로 할까요？");
    expect(replyQuestion("Options:\n- keep the cache\n- Or should I drop it?")).toBe("Or should I drop it?");
    expect(replyQuestion("> Want me to commit this?")).toBe("Want me to commit this?");
  });

  it("asks nothing: a statement at the end, after a rhetorical question", () => {
    expect(replyQuestion("Why did it fail? The cache key was null. I fixed it.")).toBeNull();
    expect(replyQuestion("왜 실패했을까요? 캐시 키가 null이었어요.\n\n고쳤어요.")).toBeNull();
    expect(replyQuestion("Shall I go on?\n\nActually, I went ahead and finished it.")).toBeNull();
  });

  it("asks nothing: a question inside a code block, or the reply ends with code", () => {
    expect(replyQuestion("Here is the check:\n\n```ts\nconst ok = a ? b : c; // why?\n```")).toBeNull();
    expect(replyQuestion("Should I run this?\n\n```sh\nnpm test\n```\n")).toBeNull();
    expect(replyQuestion("Unclosed:\n```\nwhat?")).toBeNull();
  });

  it("asks nothing: a ? inside a URL", () => {
    expect(replyQuestion("See https://example.com/search?q=cache&lang=ko for details.")).toBeNull();
    expect(replyQuestion("문서: https://example.com/page?id=3")).toBeNull();
  });

  it("a question after a code block counts", () => {
    expect(replyQuestion("```js\nx()\n```\nIs this the behaviour you want?")).toBe("Is this the behaviour you want?");
  });

  it("closing sentences after the ask do not hide it; a request to decide is an ask", () => {
    const q = "A 묶음으로 진행해도 될까요?";
    expect(replyQuestion(`${q} 괜찮으면 알려주세요.`)).toBe(q);
    expect(replyQuestion("A 묶음으로 묶어서 진행해도 될까요?\n\n원하시는 방향을 알려주세요.")).toBe("A 묶음으로 묶어서 진행해도 될까요?");
    expect(replyQuestion("진행할까요?\n\n(참고: 테스트는 이미 통과했어요.)")).toBe("진행할까요?");
    expect(replyQuestion("Should I proceed? Let me know.")).toBe("Should I proceed?");
    expect(replyQuestion("진행해도 될까요?\n\n감사합니다!")).toBe("진행해도 될까요?");
    expect(replyQuestion("진행해도 될까요? 🙂")).toBe("진행해도 될까요?");
    expect(replyQuestion(`**${q}** (B도 가능해요)`)).toBe(q);
    expect(replyQuestion("A로 진행할지 B로 진행할지 알려주세요.")).toBe("A로 진행할지 B로 진행할지 알려주세요.");
    expect(replyQuestion("선택해 주세요")).toBe("선택해 주세요");
    expect(replyQuestion("Done.\n\nWhich one do you prefer for the cache.")).toBe("Which one do you prefer for the cache.");
    expect(replyQuestion("진행할까요? 아니면 여기서 멈출까요?")).toBe("진행할까요? 아니면 여기서 멈출까요?");
    // "확인해 주세요" asks the user to check, not to decide.
    expect(replyQuestion("변경한 파일을 확인해 주세요.")).toBeNull();
  });

  it("a conditional offer closes; it neither asks nor hides the question before it", () => {
    expect(replyQuestion("Done. Let me know if you need anything else.")).toBeNull();
    expect(replyQuestion("작업을 마쳤어요. 추가로 필요한 게 있으면 말씀해 주세요.")).toBeNull();
    expect(replyQuestion("테스트 모두 통과했어요. 문제가 있으면 알려주세요.")).toBeNull();
    expect(replyQuestion("진행할까요? 문제 있으면 알려주세요.")).toBe("진행할까요?");
    expect(replyQuestion("A로 할지 B로 할지 알려주세요.")).toBe("A로 할지 B로 할지 알려주세요.");
  });

  it("a list or table of options after the question", () => {
    expect(replyQuestion("다음 중 하나를 선택해 주세요.\n- A\n- B")).toBe("다음 중 하나를 선택해 주세요.");
    expect(replyQuestion("변경 사항:\n- a\n- b")).toBeNull();
    expect(replyQuestion("어느 쪽으로 할까요?\n\n- A: 묶어서 진행\n- B: 따로 진행")).toBe("어느 쪽으로 할까요?");
    expect(replyQuestion("Which option?\n1. Keep\n2. Drop")).toBe("Which option?");
    expect(replyQuestion("어떤 방식으로 할까요?\n\n| 안 | 설명 |\n|---|---|\n| A | 묶기 |\n| B | 따로 |")).toBe("어떤 방식으로 할까요?");
    expect(replyQuestion("다음 중에서 골라 주세요:\n- A\n- B")).toBe("다음 중에서 골라 주세요");
    // A list after a plain lead-in is content.
    expect(replyQuestion("Changed files:\n- a.ts\n- b.ts")).toBeNull();
  });

  it("a ? inside inline code or ending a URL does not ask; inline code does not split a sentence", () => {
    expect(replyQuestion("Renamed `a?.b`. Done.")).toBeNull();
    expect(replyQuestion("See https://example.com/search?")).toBeNull();
    expect(replyQuestion("Should I rename `x. y` to `z`?")).toBe("Should I rename `x. y` to `z`?");
    expect(replyQuestion("결과는 다음과 같아요 (요약")).toBeNull();
  });

  it("empty or only a ? is nothing", () => {
    expect(replyQuestion("")).toBeNull();
    expect(replyQuestion("  \n\n")).toBeNull();
    expect(replyQuestion("?")).toBeNull();
  });

  it("a long sentence keeps its end after …", () => {
    const long = `${"아주 긴 설명이 이어지는 문장인데 ".repeat(20)}이대로 진행해도 될까요?`;
    const q = replyQuestion(long)!;
    expect([...q].length).toBe(REPLY_QUESTION_MAX_CHARS);
    expect(q.startsWith("…")).toBe(true);
    expect(q.endsWith("이대로 진행해도 될까요?")).toBe(true);
  });
});
