/**
 * MARK: wave4b w4-notify — §39.6: a clicked OS notification (main has already brought its window forward, restored from
 * the taskbar): back to the review tab from PRs, its chat tab, and the card / summary it was about — as on the Mac
 * (`WindowModel.openFromNotification`, `AttentionReveal`). The plan is pure; components/NotificationNotices.tsx runs it.
 */
import type { NotificationClick } from "../shared/ipc";
import type { Tab } from "./store";

/** Where the chat scrolls: a permission / question card (flashed), the plan card, the newest turn summary card. */
export type ClickReveal = { kind: "card"; requestId: string } | { kind: "plan" } | { kind: "turn" } | null;
/**
 * `showChat`: the chat the window shows (`viewedChat.viewChat`: the running chat → back to it, another → read-only).
 * `makeLive`: §57.10 a background terminal chat's wait — that chat becomes the live one (`continueInViewedChat`, held
 * while Claude works elsewhere) and its terminal takes the keyboard.
 */
export type ClickPlan = { tab: "changes" | null; showChat: string | null; reveal: ClickReveal; makeLive: string | null };

export function notificationClickPlan(
  click: NotificationClick,
  here: { tab: Tab; currentChatId: string | null; openTabIds: readonly string[]; backgroundTerminalIds?: readonly string[] },
): ClickPlan {
  const chat = click.target?.chatId ?? null;
  const tab = here.tab === "prs" ? "changes" : null;
  // §57.10 (as the Mac's NotificationNotices): the only click that switches the session — a terminal chat that runs, and
  // waits, in the background is answered in its own TUI.
  if (chat !== null && chat !== here.currentChatId && (here.backgroundTerminalIds ?? []).includes(chat)) return { tab, showChat: chat, reveal: null, makeLive: chat };
  // wave4b integration (§39.2 × §39.6), as the Mac's `WindowModel.openFromNotification`: a click never switches the
  // Claude session. The running chat's notification shows the running chat again (its card is there, also when another
  // chat is shown read-only); one from a chat the session has left since shows that chat read-only while its tab is open.
  const other = chat !== null && chat !== here.currentChatId;
  const showChat = other ? (here.openTabIds.includes(chat) ? chat : null) : here.currentChatId;
  let reveal: ClickReveal = null;
  if (click.kind === "permission" || click.kind === "question") {
    reveal = click.target?.requestId ? { kind: "card", requestId: click.target.requestId } : null;
  } else if (click.kind === "plan") {
    reveal = { kind: "plan" };
  } else if (click.kind === "turn_done") {
    reveal = { kind: "turn" };
  }
  // A chat that is not open as a tab any more: its rows are not on screen, the window only comes forward.
  if (other && showChat === null) reveal = null;
  return { tab, showChat, reveal, makeLive: null };
}

/**
 * MARK: terminal-win (§57.15) — a terminal permission toast's [한 번 허용] / [거부]: the dialog it answers, only while that
 * chat is still the live terminal chat (else the engine has no such dialog for it) — as the Mac's banner actions. null:
 * not an answer, or nothing to answer any more.
 */
export function notificationAnswerPlan(click: NotificationClick, liveTerminalChatId: string | null): { chatId: string; requestId: string; allow: boolean } | null {
  const chatId = click.target?.chatId;
  const requestId = click.target?.requestId;
  if (click.answer === undefined || click.kind !== "permission" || !chatId || !requestId || chatId !== liveTerminalChatId) return null;
  return { chatId, requestId, allow: click.answer };
}
