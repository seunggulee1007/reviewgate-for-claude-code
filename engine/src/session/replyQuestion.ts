/**
 * §58.1 (docs/PROTOCOL.md): Claude's last reply ends by asking the user something — then the Changes list's primary is
 * "Accept All & Reply" (accept, send nothing, focus the message box), not "Accept All & Continue": a "Continue." after
 * "A 묶음으로 묶어서 진행해도 될까요?" reads as "yes".
 *
 * Biased toward finding the ask — a miss sends "Continue." as a yes, a false hit costs one click (⋯ › "Continue Anyway"):
 * 1. The reply splits into blocks at blank lines outside code fences; a reply that ends with a code block (or inside an
 *    unclosed one) asks nothing.
 * 2. Closing sentences after the ask do not count: a parenthetical note, "참고:" / "Note:", emoji only, thanks — and a
 *    request to decide ("알려주세요", "let me know", …), which is an ask itself (5). A last block of nothing else steps
 *    back one block.
 * 3. A last list / table (≤ 8 lines) is the options: the line or block before it is the ask when it ends with "?" or ":"
 *    and holds a question or a request to decide.
 * 4. The question is the block's last sentence ending with "?" / "？" (not inside a URL or inline code) when every
 *    sentence after it is closing — or an alternative question ("아니면 …?", "Or …?"), quoted with it.
 * 5. Without one, a last sentence that asks the user to decide (DECISION_RE; not "확인해 주세요") is the ask — unless it
 *    is a conditional offer ("문제가 있으면 알려주세요", "let me know if you need anything else"), which only closes.
 */

/** `session.lastReplyQuestion` is at most this long: a longer sentence keeps its end (the asking part) after "…". */
export const REPLY_QUESTION_MAX_CHARS = 120;
/** A list or table longer than this is content, not the options of a question. */
const OPTION_LINES_MAX = 8;

const FENCE_RE = /^\s*(```|~~~)/;
const DECISION_RE = /(알려\s?주세요|말씀해\s?주세요|선택해\s?주세요|골라\s?주세요|정해\s?주세요|결정해\s?주세요|답해\s?주세요|let me know|please confirm|which (?:one|option) (?:do|would) you)/i;
/** A request to decide that is only an offer ("필요하면 알려주세요"): a closing sentence, not an ask. */
const OFFER_RE = /(if you|if there|if anything|anything else|any (?:other|further|more)|있으면|필요하면|필요하시면|원하시면|궁금한)/i;
/** Emphasis, closing quotes / brackets and emoji that may follow the "?" (`**진행할까요?**`, `진행할까요? 🙂`). */
const TRAILING_RE = /[\s*_~`"'”’)\]」』\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F]+$/u;
/** List, quote and heading marks in front of a line, and the emphasis that opens it. */
const LEADING_RE = /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?[*_~]*/;
const OPTION_LINE_RE = /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/;
/** A sentence ends at . ! ? (or their full-width forms), maybe closed by emphasis or a quote, followed by a space. */
const SENTENCE_END_RE = /(?<=[.!?。！？][*_"'”’」』]*)\s+/u;
const INLINE_CODE_RE = /`[^`\n]*`/g;
const URL_RE = /https?:\/\/[^\s)>\]]+/g;
const CLOSING_LINE_RE = /^(?:\(.*\)|(?:참고|note)\s*[:：].*)$/is;
const THANKS_RE = /^(?:감사합니다|고맙습니다|고마워요|thanks|thank you)[\s.!~]*$/iu;
const ALTERNATIVE_RE = /^(?:아니면|혹은|or\b)/i;

type Sentence = { text: string; asks: boolean; closing: boolean; decision: boolean };
type Block = { code: boolean; lines: string[] };

/** The question the reply ends with, or null when it ends with anything else. */
export function replyQuestion(reply: string): string | null {
  const blocks = blocksOf(reply);
  let i = blocks.length - 1;
  if (i < 0 || blocks[i]!.code) return null;
  const last = askOf(blocks, i);
  if (last.question) return clip(last.question);
  // Nothing but closing sentences (and requests to decide): the ask may be the block before.
  if (last.onlyClosing && i > 0 && !blocks[--i]!.code) {
    const before = askOf(blocks, i);
    if (before.question) return clip(before.question);
    if (!last.decision && before.decision) return clip(before.decision);
  }
  return last.decision ? clip(last.decision) : null;
}

/** Blocks at blank lines; a fenced code block is one block (an unclosed fence runs to the end). */
function blocksOf(reply: string): Block[] {
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (const line of reply.replace(/\r\n?/g, "\n").split("\n")) {
    if (cur?.code) {
      cur.lines.push(line);
      if (FENCE_RE.test(line)) cur = null;
      continue;
    }
    if (FENCE_RE.test(line)) {
      cur = { code: true, lines: [line] };
      blocks.push(cur);
    } else if (line.trim() === "") {
      cur = null;
    } else if (cur) {
      cur.lines.push(line);
    } else {
      cur = { code: false, lines: [line] };
      blocks.push(cur);
    }
  }
  return blocks;
}

/** What block `i` asks: its question (rule 4, through rule 3's options), its request to decide, whether it only closes. */
function askOf(blocks: Block[], i: number): { question: string | null; decision: string | null; onlyClosing: boolean } {
  const lines = blocks[i]!.lines;
  let options = 0;
  while (options < lines.length && OPTION_LINE_RE.test(lines[lines.length - 1 - options]!)) options++;
  if (options > 0 && options <= OPTION_LINES_MAX) {
    // Rule 3: the options' lead-in — the rest of this block, or the block before when the list is all of it.
    const lead = options < lines.length ? lines.slice(0, lines.length - options) : i > 0 && !blocks[i - 1]!.code ? blocks[i - 1]!.lines : [];
    const end = lead.length > 0 ? masked(lead[lead.length - 1]!).replace(TRAILING_RE, "") : "";
    if (/[?？:：]$/.test(end) || (DECISION_RE.test(end) && !OFFER_RE.test(end))) {
      const r = questionIn(sentencesOf(lead), true);
      if (r.question || r.decision) return { ...r, onlyClosing: false };
    }
  }
  return questionIn(sentencesOf(lines), false);
}

/** Rules 4 and 5 over one block's sentences; `leadIn`: a sentence ending with ":" (the options follow) closes too. */
function questionIn(all: Sentence[], leadIn: boolean): { question: string | null; decision: string | null; onlyClosing: boolean } {
  const sentences = leadIn ? all.map((s) => (/[:：]$/.test(s.text) ? { ...s, closing: true } : s)) : all;
  let decision: string | null = null;
  for (let j = sentences.length - 1; j >= 0; j--) {
    const s = sentences[j]!;
    if (s.asks) {
      const prev = sentences[j - 1];
      // "진행할까요? 아니면 멈출까요?": both are the question.
      const question = ALTERNATIVE_RE.test(s.text) && prev?.asks ? `${prev.text} ${s.text}` : s.text;
      return { question, decision, onlyClosing: false };
    }
    if (s.decision) {
      decision ??= s.text;
      continue;
    }
    if (!s.closing) return { question: null, decision, onlyClosing: false };
  }
  return { question: null, decision, onlyClosing: true };
}

/** A block's sentences: line by line (a line is never part of the sentence after it), split outside URLs and inline code. */
function sentencesOf(lines: string[]): Sentence[] {
  const out: Sentence[] = [];
  for (const raw of lines) {
    const line = raw.replace(LEADING_RE, "").trim();
    if (!line) continue;
    if (CLOSING_LINE_RE.test(line)) {
      out.push({ text: line, asks: false, closing: true, decision: false });
      continue;
    }
    const mask = masked(line);
    let start = 0;
    const re = new RegExp(SENTENCE_END_RE.source, "gu");
    const pieces: [string, string][] = [];
    for (let m = re.exec(mask); m; m = re.exec(mask)) {
      pieces.push([line.slice(start, m.index), mask.slice(start, m.index)]);
      start = m.index + m[0].length;
    }
    pieces.push([line.slice(start), mask.slice(start)]);
    for (const [text, m] of pieces) {
      const t = tidy(text);
      if (!t) continue;
      const bare = t.replace(/[\s\p{P}\p{S}\p{Extended_Pictographic}\p{Emoji_Modifier}\u200D\uFE0F]/gu, "");
      const offer = DECISION_RE.test(t) && OFFER_RE.test(t);
      const closing = bare === "" || offer || CLOSING_LINE_RE.test(text.trim().replace(/^[*_~]+/, "")) || THANKS_RE.test(t);
      out.push({ text: t, asks: !closing && /[?？]$/.test(m.replace(TRAILING_RE, "")) && t.length > 1, closing, decision: !closing && DECISION_RE.test(t) });
    }
  }
  return out;
}

/** URLs and inline code as "x": a "?" or "." inside them neither ends a sentence nor asks. */
function masked(s: string): string {
  return s.replace(INLINE_CODE_RE, (c) => "x".repeat(c.length)).replace(URL_RE, (u) => "x".repeat(u.length));
}

/** The sentence as quoted: no leading emphasis, no trailing emphasis / quotes / emoji, no "(" left open. */
function tidy(s: string): string {
  let t = s.trim().replace(/^[*_~]+/, "").replace(TRAILING_RE, "");
  if ((t.match(/\(/g)?.length ?? 0) > (t.match(/\)/g)?.length ?? 0)) t = t.replace(/\((?![^(]*\))/, "").trim();
  return t;
}

function clip(question: string): string | null {
  const chars = [...question.trim().replace(/\s*[:：]$/, "")]; // a lead-in's ":" (the options followed)
  if (chars.length <= 1) return null;
  return chars.length > REPLY_QUESTION_MAX_CHARS ? `…${chars.slice(1 - REPLY_QUESTION_MAX_CHARS).join("")}` : chars.join("");
}
