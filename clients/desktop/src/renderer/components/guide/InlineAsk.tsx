/**
 * MARK: guide — docs/PROTOCOL.md §80: ask at the code, on screen. The composer under its spot (one-click chips, a field:
 * Enter sends, Shift+Enter a new line, Esc closes; a refusal stays in it) and the answer cards under their anchors —
 * the question on one line, the answer as the side panel renders it, at most 240 px with its own scroll; a click on the
 * head folds it; 이어서 묻기, 패널에서 열기, ×, and a stop while it answers. A card about an earlier version is folded and
 * says so.
 */
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { SideAnchor, SideThread } from "@reviewgate/engine";
import { ASK_CHIPS, askPlace, chipLabel } from "../../explainQuestions";
import { useGuide } from "../../guideStore";
import { t } from "../../i18n";
import { isComposing, isEnter, type ImeKeyLike } from "../../ime";
import { spotAnchor, spotQuestion, useInlineAsk, type AskSpot } from "../../inlineAsk";
import { lastAnswer } from "../../sideThreads";
import { useStore } from "../../store";
import { showToast } from "../../toast";
import { Markdown } from "../chat/Markdown";
import "./guide.css";

/**
 * §80.2: a question asked at once at the code (§77's 문법 설명 / 변경 요약) — `inline` and the file's current blob added, so
 * its card opens under the anchor; the side panel stays as it is. A refusal is a toast (there is no composer to hold it).
 */
export function askAtCode(anchor: Omit<SideAnchor, "inline" | "blob"> & { path: string }, question: string): Promise<void> {
  const s = useStore.getState();
  const blob = s.state.changedFiles.find((f) => f.path === anchor.path)?.blob;
  return s.askInline(question, { anchor: { ...anchor, inline: true, ...(blob ? { blob } : {}) } }).then((refusal) => {
    if (refusal !== null) showToast(refusal);
  });
}

/** What the spot is called in the field's placeholder: `sync.py:42`, `sync.py:40–52`, `sync.py`. */
function spotPlace(spot: AskSpot): string {
  if (spot.kind === "hunk") return askPlace(spot.path);
  if (spot.kind === "block") return askPlace(spot.path, spot.start, spot.end);
  return askPlace(spot.path, spot.line, spot.last);
}

/** A right-click in a composer or a card is theirs (not the line menu of the code above). */
const keep = (e: SyntheticEvent) => e.stopPropagation();

/** The field (disabled while it sends) takes the focus back when a refusal comes, to edit the question. */
function useRefocusOn(error: string | null) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (error) field.current?.focus();
  }, [error]);
  return field;
}

/**
 * The field's keys: Enter sends (not the one confirming an IME composition; Shift+Enter is a new line), Esc closes — both
 * kept from the window's own keys (Esc would stop the running turn).
 */
export function fieldKeys(onSend: () => void, onClose: () => void) {
  return (e: ImeKeyLike & { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; preventDefault(): void; stopPropagation(): void }) => {
    if (isComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (isEnter(e) && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      onSend();
    }
  };
}

/**
 * Esc on a chip or a button of a composer (its field has its own keys) closes it as in the field — not the terminal drawer
 * around it (TerminalSplit.tsx closes on an Esc outside text fields), not the running turn.
 */
export function groupEscape(onClose: () => void) {
  return (e: ImeKeyLike & { preventDefault(): void; stopPropagation(): void }) => {
    if (e.key !== "Escape" || isComposing(e)) return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };
}

/** §80.1: the composer right under its spot (the pane's full width in split). */
export function InlineComposer({ spot }: { spot: AskSpot }) {
  const askInline = useStore((s) => s.askInline);
  const blob = useStore((s) => s.state.changedFiles.find((f) => f.path === spot.path)?.blob);
  const close = useInlineAsk((s) => s.close);
  const text = useInlineAsk((s) => s.draft);
  const setText = useInlineAsk((s) => s.setDraft);
  const opened = useInlineAsk((s) => s.blob);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRefocusOn(error);
  // §80.1: the field takes the keyboard once, as the composer opens — not when it is drawn again later (the terminal's
  // drawer reopened by itself after a turn: the keys typed to Claude stay Claude's).
  useEffect(() => {
    const s = useInlineAsk.getState();
    if (!s.takesFocus) return;
    field.current?.focus();
    s.tookFocus();
  }, [field]);
  // §80.1: a snapshot moved the file to another blob (a part reverted, a new turn collected): the line is other code now —
  // it closes, says so, and keeps the text for the next composer on this file.
  useEffect(() => {
    if (useInlineAsk.getState().closeIfStale(blob)) showToast(t("The file changed, so the ask box closed — what you typed is back when you ask here again"));
  }, [blob]);
  const send = async (question: string) => {
    if (sending || !question.trim()) return;
    setSending(true);
    setError(null);
    const refusal = await askInline(question, { anchor: spotAnchor(spot, opened ?? blob) });
    setSending(false);
    if (refusal === null) close();
    else setError(refusal);
  };
  const onKey = fieldKeys(() => void send(text), close);
  const place = spotPlace(spot);
  return (
    <div className="inline-ask" role="group" aria-label={t("Ask here: {0}", place)} data-testid="Inline ask" onContextMenu={keep} onKeyDown={groupEscape(close)}>
      <div className="inline-ask-row">
        {ASK_CHIPS.map((chip) => (
          <button key={chip} type="button" className="side-chip" disabled={sending} onClick={() => void send(spotQuestion(chip, spot))} title={sending ? t("Asking…") : t("Ask it now — the answer opens here")} data-testid={`Inline ask ${chip}`}>
            {chipLabel(chip)}
          </button>
        ))}
        <span className="spacer" />
        <button type="button" className="plain small" onClick={close} title={t("Close (Esc)")} aria-label={t("Close")} data-testid="Inline ask close">
          ×
        </button>
      </div>
      <div className="inline-ask-row">
        <textarea
          ref={field}
          rows={1}
          value={text}
          disabled={sending}
          placeholder={t("Ask about {0}… (Enter sends, Shift+Enter a new line)", place)}
          aria-label={t("Your question about {0}", place)}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          data-testid="Inline ask field"
        />
        <button type="button" className="primary small" disabled={sending || !text.trim()} onClick={() => void send(text)} title={sending ? t("Asking…") : !text.trim() ? t("Type a question first") : t("Ask (Enter)")} data-testid="Inline ask send">
          {t("Ask")}
        </button>
      </div>
      {sending && <div className="caption faint">{t("Asking…")}</div>}
      {error && (
        <div className="inline-ask-error" role="alert" data-testid="Inline ask refusal">
          {error}
        </div>
      )}
    </div>
  );
}

/** The cards at one anchor, oldest first. */
export function InlineCards({ threads, earlier }: { threads: readonly SideThread[]; earlier: ReadonlySet<string> }) {
  return (
    <div className="inline-cards" onContextMenu={keep}>
      {threads.map((th) => (
        // A card that turns into one about an earlier version (the file changed) starts over folded.
        <InlineCard key={earlier.has(th.id) ? `${th.id}:earlier` : th.id} thread={th} earlier={earlier.has(th.id)} />
      ))}
    </div>
  );
}

/** The answer's first words, for a folded card. */
function firstWords(text: string): string {
  const flat = text.replace(/[#*_`>]+/g, "").replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}

/** §80.2: one thread asked at the code. */
export function InlineCard({ thread, earlier }: { thread: SideThread; earlier: boolean }) {
  const live = useStore((s) => s.side.live[thread.id]);
  const cancel = useStore((s) => s.sideCancel);
  const openThread = useStore((s) => s.openSideThread);
  const hideCard = useGuide((s) => s.hideCard);
  const [folded, setFolded] = useState(earlier);
  const [more, setMore] = useState(false);
  const running = thread.status === "running";
  const question = thread.title || thread.messages.find((m) => m.role === "user")?.text.split("\n")[0] || t("(untitled)");
  const answer = lastAnswer(thread, live);
  // The first question is the head; the answers and any follow-ups below it.
  const rest = thread.messages.slice(thread.messages[0]?.role === "user" ? 1 : 0);
  return (
    <div className={`inline-card${folded ? " folded" : ""}${earlier ? " earlier" : ""}`} role="group" aria-label={t("Answer: {0}", question)} data-testid={`Inline card ${thread.id}`}>
      <div className="inline-card-head">
        <button type="button" className="inline-card-title" aria-expanded={!folded} onClick={() => setFolded(!folded)} title={`${question}\n${folded ? t("Click to show the answer") : t("Click to fold")}`} data-testid="Inline card fold">
          <span className="chev" aria-hidden="true">{folded ? "▸" : "▾"}</span>
          <span className="inline-card-q">{question}</span>
          {folded && answer && <span className="inline-card-a">— {firstWords(answer)}</span>}
        </button>
        {earlier && (
          <span className="pill gray inline-card-earlier" title={t("The file changed since — the answer may not match the code you see")}>
            {t("Asked about an earlier version")}
          </span>
        )}
        {running && (
          <button type="button" className="plain small" onClick={() => cancel(thread.id)} title={t("Stop answering")} aria-label={t("Stop")} data-testid="Inline card stop">
            ■
          </button>
        )}
        <button type="button" className="plain small" disabled={running} onClick={() => setMore(true)} title={running ? t("Wait for the answer first.") : t("Ask a follow-up in this card")} data-testid="Inline card more">
          {t("Ask more")}
        </button>
        <button type="button" className="plain small" onClick={() => openThread(thread.id)} title={t("Opens this thread in the side question panel")} data-testid="Inline card open">
          {t("Open in panel")}
        </button>
        <button type="button" className="plain small" onClick={() => hideCard(thread.id)} title={t("Hides this card from the diff — the thread stays in the side question panel")} aria-label={t("Hide")} data-testid="Inline card hide">
          ×
        </button>
      </div>
      {!folded && (
        <div className="inline-card-body" data-testid="Inline card body">
          {rest.map((m, i) =>
            m.role === "user" ? (
              <div key={i} className="inline-card-follow">
                {m.text}
              </div>
            ) : m.text ? (
              <Markdown key={i} text={m.text} />
            ) : m.stopReason === "interrupted" ? (
              <span key={i} className="caption faint">
                {t("(stopped)")}
              </span>
            ) : null,
          )}
          {running && (live?.text ? <Markdown text={live.text} /> : <span className="caption faint">{t("Thinking…")}</span>)}
          {thread.status === "error" && (
            <div className="side-error">
              <span className="bold">{t("The side question failed")}</span>
              {thread.error && <span className="caption mono">{thread.error}</span>}
            </div>
          )}
        </div>
      )}
      {more && <FollowUp threadId={thread.id} onDone={() => setMore(false)} />}
    </div>
  );
}

/** "이어서 묻기": an inline field under the card (`side_ask {threadId, question}`); a refusal stays in it. */
function FollowUp({ threadId, onDone }: { threadId: string; onDone: () => void }) {
  const askInline = useStore((s) => s.askInline);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRefocusOn(error);
  const send = async () => {
    if (sending || !text.trim()) return;
    setSending(true);
    setError(null);
    const refusal = await askInline(text, { threadId });
    setSending(false);
    if (refusal === null) onDone();
    else setError(refusal);
  };
  return (
    <div className="inline-ask follow" data-testid="Inline card follow-up" onKeyDown={groupEscape(onDone)}>
      <div className="inline-ask-row">
        <textarea
          ref={field}
          rows={1}
          value={text}
          disabled={sending}
          placeholder={t("Ask a follow-up…")}
          aria-label={t("Follow-up question")}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={fieldKeys(() => void send(), onDone)}
        />
        <button type="button" className="primary small" disabled={sending || !text.trim()} onClick={() => void send()} title={sending ? t("Asking…") : !text.trim() ? t("Type a question first") : t("Ask (Enter)")}>
          {t("Ask")}
        </button>
        <button type="button" className="plain small" onClick={onDone} title={t("Close (Esc)")} aria-label={t("Close")}>
          ×
        </button>
      </div>
      {error && (
        <div className="inline-ask-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
