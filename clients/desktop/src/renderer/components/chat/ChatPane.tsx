/** The chat column (the Mac app's `ChatView`): tab strip (M15), transcript, HUD strip, composer and the engine log. */
import { useLayoutEffect, useRef } from "react";
import { chatFixedHeight } from "../../chatColumnFit";
import { isDiffCollapsed } from "../../friction";
import { useStore } from "../../store";
import { ChatTabs } from "./ChatTabs";
import { Composer } from "./Composer";
import { ContextWarningBanner } from "./ContextWarningBanner";
import { HUDStrip } from "./HUDStrip";
import { PeerCard } from "./PeerCard";
import { PermissionNotices } from "./PermissionBits";
import { PermissionSlot } from "./PermissionLine"; // MARK: r2-review-flow (M27)
import { PlanCard } from "./PlanCard";
import { QuestionSlot } from "./QuestionCard"; // MARK: r1-composer M08
import { SidecarLog } from "./SidecarLog";
import { StatusLine } from "./StatusLine"; // MARK: wave6 w6-statusline (§44.2)
import { Transcript } from "./Transcript";
import { ImportedChatNotice } from "../OtherSessions"; // MARK: wave3 desktop-session
import { MovedChatBar } from "./ChatMoveViews"; // MARK: wave4b w4b-follow
import "./chat.css";
import "./composer.css";
import { useViewing } from "../../viewedChat"; // MARK: wave4b w4b-tabs
import { chatKindOf } from "../../terminal/terminalChat"; // §57.17
import { TerminalChatColumn } from "../terminal/TerminalChatColumn"; // §57.17

export default function ChatPane() {
  const width = useStore((s) => s.ui.chatWidth);
  // With the diff pane collapsed (M16) the chat takes the whole width regardless of the remembered split.
  const fullWidth = useStore((s) => isDiffCollapsed(s.state, s.ui, s.selectedPath));
  const viewing = useViewing(); // MARK: wave4b w4b-tabs — §39.2: the running chat's plan waits until it is shown
  // §57.5 / §57.17: a terminal chat's column is Claude Code itself — no transcript, HUD, cards or composer.
  const terminal = useStore((s) => chatKindOf(s.state, viewing?.id ?? s.state.sessions?.currentId) === "terminal");
  const paneRef = useRef<HTMLDivElement>(null);
  useChatColumnFloor(paneRef, !terminal);
  if (terminal) {
    // The terminal split (TerminalSplit) sizes it: the chat column's remembered width is a chat's.
    return (
      <div className="pane chat" data-testid="Chat pane">
        <ChatTabs />
        <TerminalChatColumn />
      </div>
    );
  }
  return (
    <div ref={paneRef} className="pane chat" style={width && !fullWidth ? { flex: `0 1 ${width}px` } : undefined} data-testid="Chat pane">
      <ChatTabs />
      {/* wave3 desktop-session — §36.9 a chat imported from the terminal */}
      <ImportedChatNotice />
      <Transcript />
      <HUDStrip />
      <PermissionNotices />
      {/* r2-review-flow M27 — the open permission cards, whole above the composer; the transcript keeps one line per card */}
      <PermissionSlot />
      {/* r1-composer M08 — Claude's open question, the card the message box answers (none while another chat is shown) */}
      <QuestionSlot />
      {!viewing && <PlanCard />}
      <ContextWarningBanner />
      <PeerCard />
      {/* wave4b w4b-follow — §39.4 "옮김 → <worktree>" / why a move was refused */}
      <MovedChatBar />
      <Composer />
      {/* wave6 w6-statusline — §44.2 the user's Claude Code status line, under the input as in the terminal */}
      <StatusLine />
      <SidecarLog />
    </div>
  );
}

/**
 * The panes row's floor in a short window: what the column's parts but the transcript take (chatColumnFit.ts), as
 * `--chat-fixed-height` on `.main` — kept up to date as a card, a banner or the message box changes height.
 */
function useChatColumnFloor(ref: React.RefObject<HTMLDivElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const pane = ref.current;
    const main = pane?.closest<HTMLElement>(".main");
    if (!on || !pane || !main || typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return;
    const isTranscript = (el: Element) => el.classList.contains("transcript-wrap");
    const measure = () => {
      const parts = [...pane.children].map((el) => {
        const cs = getComputedStyle(el);
        return { height: el.getBoundingClientRect().height, marginTop: parseFloat(cs.marginTop) || 0, marginBottom: parseFloat(cs.marginBottom) || 0, transcript: isTranscript(el) };
      });
      main.style.setProperty("--chat-fixed-height", `${chatFixedHeight(parts)}px`);
    };
    const sizes = new ResizeObserver(measure);
    const watch = () => {
      sizes.disconnect();
      for (const el of pane.children) if (!isTranscript(el)) sizes.observe(el);
      measure();
    };
    const children = new MutationObserver(watch); // a card or a banner comes or goes
    children.observe(pane, { childList: true });
    watch();
    return () => {
      sizes.disconnect();
      children.disconnect();
      main.style.removeProperty("--chat-fixed-height");
    };
  }, [ref, on]);
}

export { Composer, HUDStrip, PlanCard, SidecarLog, Transcript };
