/**
 * One-line pending-review banner above the composer. It never implies that sending accepts: a message
 * sent while files await review is a question, and the list survives it (docs/PROTOCOL.md §10).
 * wave2 desktop-flow (§34.3, comp-04): it says what a send does to the review — Claude's new changes join it on the same
 * starting point; accept or reject first to review them on their own. Sweep 2 a.2: that explanation sits behind "?" so
 * the banner is one line beside an open review.
 */
import { useState } from "react";
import { t } from "../../i18n";
import { useStore } from "../../store";
import { removeQueued } from "../../sendQueue";
import { acceptAndSendHelp, acceptAndSendTitle, holdHelp, holdTitle, reviewFirstAcceptBlocker, reviewFirstBlockedHelp, reviewFirstHolds } from "../../reviewFirst"; // §64
import { ReviewFirstAllowTurnButton } from "./ErrorNoticeRow"; // sweep 3.10
import { showToast } from "../../toast";
import { continuePrimary, continuePrimaryBlocker, continuePrimaryHelp, continuePrimaryTitle, liveContinueChat, runContinuePrimary } from "../../acceptAllContinue"; // MARK: accept-continue-ui
import { needsAcceptAllDialog } from "../../acceptAllAction";
import { useViewing } from "../../viewedChat";
import "../reviewRound.css";

export function PendingBanner() {
  const state = useStore((s) => s.state);
  useViewing(); // §58.1: the button's reason follows the chat shown
  // Sweep 2 a.2: what a send does to the review is a disclosure ("?"), not three lines over a ~300 px chat column.
  const [whyOpen, setWhyOpen] = useState(false);
  const waiting = state.gate.pendingCount + state.gate.changesRequestedCount;
  if (waiting === 0) return null;
  if (state.gate.reviewFirst?.mode === "prompts") return <ReviewFirstBanner waiting={state.gate.reviewFirst.waiting} />; // §64
  // Flow sweep 2.14 → sweep 2 a.2: one short line ("리뷰 대기 3개 · 질문 가능"); the Mac's whole sentence on hover.
  const text = t("{0} waiting for review · you can ask", waiting);
  const sentence = t("{0} waiting for review — you can still ask", waiting);
  // §64 (`reviewFirst: edits`, the default): the answer may change only the files under review until the user decided.
  const merge = state.gate.reviewFirst?.mode === "edits"
    ? t("Until you accept or reject these files, Claude may fix them but not change other files (Settings › Review).")
    : t("Sending now adds Claude's new changes to this review (same starting point). To review them separately, accept or reject first.");
  return (
    <div className="pending-banner" title={t("Next pending file ⌘] · previous ⌘[ · Accept ⌘⇧A · Reject ⌘⇧R · Request changes ⌘⇧C")} data-testid="Pending review banner">
      <div className="row pending-head" style={{ gap: 6 }}>
        <div className="grow pending-text" title={sentence} data-testid="Pending review text">☑ {text}</div>
        <button
          type="button"
          className="plain tiny pending-why"
          aria-expanded={whyOpen}
          aria-label={t("What a message does to this review")}
          title={whyOpen ? t("Hide the explanation") : merge}
          onClick={() => setWhyOpen(!whyOpen)}
          data-testid="Pending merge toggle"
        >
          ?
        </button>
        {state.gate.pendingCount > 0 && <ContinueButton />}
      </div>
      {whyOpen && <div className="caption pending-merge" data-testid="Pending merge note">{merge}</div>}
      <ReviewFirstHoldRow whyOpen={whyOpen} />
    </div>
  );
}

/**
 * Sweep 3.10 — §64 `edits`: what the rule did and the way past it, on the banner that explains it: the calls it denied
 * ("막힌 호출 N건") and [이번 턴만 허용] (off with its reason between turns or once allowed). Sweep 2 a.2: before the rule
 * denied anything the button is part of the "?" explanation, not a row of its own.
 */
function ReviewFirstHoldRow({ whyOpen }: { whyOpen: boolean }) {
  const rule = useStore((s) => s.state.gate.reviewFirst);
  const running = useStore((s) => s.state.gate.phase === "running");
  if (rule?.mode !== "edits" || (rule.blocked === 0 && !(running && whyOpen))) return null;
  return (
    <div className="row" style={{ gap: 6, marginTop: 4 }} data-testid="Review first hold">
      {rule.blocked > 0 ? (
        <span className="caption orange grow" title={reviewFirstBlockedHelp("edits")} data-testid="Review first blocked count">{t("{0} blocked call(s)", rule.blocked)}</span>
      ) : (
        <span className="grow" />
      )}
      {/* Sweep 2 b.2: a way past the rule, not the banner's main action — lighter than Accept / Continue */}
      <ReviewFirstAllowTurnButton className="small plain pending-allow" testId="Allow this turn from pending banner" />
    </div>
  );
}

/**
 * §64 `prompts`: a new message waits until the review is done — "리뷰를 먼저 끝내세요 — 대기 N개", and while one waits
 * [N개 수락 후 보내기] (every pending file accepted, then that message; off with the reason while it cannot go).
 */
function ReviewFirstBanner({ waiting }: { waiting: number }) {
  const state = useStore((s) => s.state);
  const held = useStore((s) => (s.queue.items[0] && reviewFirstHolds(s.state.gate, s.queue.items[0].text) ? s.queue.items[0] : null));
  const blocker = reviewFirstAcceptBlocker(state);
  const pending = state.gate.pendingCount;
  const acceptAndSend = () => {
    const st = useStore.getState();
    const first = st.queue.items[0];
    if (!first || reviewFirstAcceptBlocker(st.state) !== null) return;
    useStore.setState((x) => ({ queue: { ...x.queue, items: removeQueued(x.queue.items, first.id) } }));
    const { id: _id, text, ...extras } = first;
    st.send(text, { acceptPending: true, ...extras });
    showToast(t("Accepted {0} files and sent your message", pending));
  };
  return (
    <div className="pending-banner row" style={{ gap: 6 }} title={holdHelp()} data-testid="Review first banner">
      <div className="truncate grow">✋ {holdTitle(waiting)}</div>
      {held && (
        <button type="button" className="small" disabled={blocker !== null} onClick={acceptAndSend} title={blocker ?? acceptAndSendHelp()} data-testid="Review first accept and send">
          {acceptAndSendTitle(pending)}
        </button>
      )}
    </div>
  );
}

/**
 * MARK: accept-continue-ui — §58.1: the Changes list's one click here too, so nobody types "accepted, continue".
 * continue-states: the same primary as the list (accept all / the rest, or the change request).
 */
function ContinueButton() {
  const state = useStore((s) => s.state);
  const primary = continuePrimary(state);
  if (!primary) return null;
  const chat = liveContinueChat();
  const blocked = continuePrimaryBlocker(state, chat);
  const title = continuePrimaryTitle(primary);
  return (
    <button
      type="button"
      className="small"
      disabled={blocked !== null}
      onClick={() => runContinuePrimary()}
      title={blocked ?? continuePrimaryHelp(state, chat, needsAcceptAllDialog())}
      aria-label={title}
      data-testid="Pending banner accept all and continue"
    >
      {title}
    </button>
  );
}
