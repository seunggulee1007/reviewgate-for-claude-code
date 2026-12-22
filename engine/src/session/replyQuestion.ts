/**
 * §58.1 (docs/PROTOCOL.md): Claude's last reply ends by asking the user something — then the Changes list's primary is
 * "Accept All & Reply" (accept, send nothing, focus the message box), not "Accept All & Continue": a "Continue." after
 * "A 묶음으로 묶어서 진행해도 될까요?" reads as "yes".
 *
 * The rule, kept simple on purpose: take the reply (the main agent's text after its last tool call); a reply that ends
 * inside or right after a code block asks nothing; else its last non-empty line, without list / quote / heading marks
 * and trailing emphasis or closing quotes, must end with "?" or "？" — its last sentence is the question. A "?" inside a
 * URL or code never ends a line this way; a question mid-text followed by a statement is not the end.
 */

/** `session.lastReplyQuestion` is at most this long: a longer sentence keeps its end (the asking part) after "…". */
export const REPLY_QUESTION_MAX_CHARS = 120;

const FENCE_RE = /^\s*(```|~~~)/;
/** Emphasis, closing quotes and brackets that may follow the "?" (`**진행할까요?**`, `"Shall I?"`). */
const TRAILING_RE = /[\s*_~`"'”’)\]」』]+$/u;
/** List, quote and heading marks in front of the line. */
const LEADING_RE = /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?/;
/** A sentence ends at . ! ? (or their full-width forms) followed by a space. */
const SENTENCE_END_RE = /(?<=[.!?。！？])\s+/u;

/** The question the reply ends with, or null when it ends with anything else. */
export function replyQuestion(reply: string): string | null {
  const lines = reply.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  if (lines.length === 0) return null;
  // Inside an unclosed code block, or a closing fence as the last line: the reply ends with code.
  if (lines.filter((l) => FENCE_RE.test(l)).length % 2 === 1 || FENCE_RE.test(lines[lines.length - 1]!)) return null;
  const last = lines[lines.length - 1]!.replace(TRAILING_RE, "");
  if (!/[?？]$/u.test(last)) return null;
  const sentences = last.replace(LEADING_RE, "").replace(/^[*_~]+/, "").split(SENTENCE_END_RE);
  const question = [...sentences[sentences.length - 1]!.trim()];
  if (question.length <= 1) return null;
  return question.length > REPLY_QUESTION_MAX_CHARS ? `…${question.slice(1 - REPLY_QUESTION_MAX_CHARS).join("")}` : question.join("");
}
