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
