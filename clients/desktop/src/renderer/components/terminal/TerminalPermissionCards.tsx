/**
 * §57.15 / §57.17: Claude Code's permission dialogs the app may answer, over a live terminal chat's terminal
 * (`session.terminal.permissions`, oldest first) — the tool, what it would do, ReviewGate's own reason when the §57.8
 * guard asked first, and [거부] / [한 번 허용]. The TUI's dialog stays open: whichever is answered first counts,
 * "always allow" stays in the terminal. No "Allow and follow": this client moves no terminal chats (the engine offers
 * no `canFollow`).
 * The Mac's `TerminalPermissionCards`, with its words.
 */
import type { TerminalPermission } from "@reviewgate/engine";
import { t } from "../../i18n";
import { useStore } from "../../store";
import { engineRequest, refusalOf } from "../../engineRequest";
import { refusalMessage } from "../../errorCodes";

export function TerminalPermissionCards(props: { chatId: string }) {
  const permissions = useStore((s) => s.state.session.terminal?.permissions);
  if (!permissions || permissions.length === 0) return null;
  return (
    <div className="terminal-permissions" data-testid="Terminal chat permissions">
      {permissions.map((p) => (
        <TerminalPermissionCard key={p.requestId} chatId={props.chatId} permission={p} />
      ))}
    </div>
  );
}

function TerminalPermissionCard({ chatId, permission }: { chatId: string; permission: TerminalPermission }) {
  const answer = (allow: boolean) => void answerTerminalPermission(chatId, permission.requestId, allow);
  return (
    <div
      className="perm terminal-permission"
      role="group"
      aria-label={t("Permission request from Claude Code: {0}", permission.toolName)}
      data-testid={`Terminal permission ${permission.requestId}`}
    >
      <div className="head">
        <span className="orange" aria-hidden="true">✋</span>
        <span className="title grow truncate">{t("Claude Code asks to use {0}", permission.toolName)}</span>
        <span
          className="caption muted"
          title={t("The terminal's own dialog is still open — whichever you answer first counts. “Always allow” is only in the terminal.")}
        >
          {t("Or answer in the terminal")}
        </span>
      </div>
      {permission.summary !== "" && (
        <pre className="mono" title={permission.summary} data-testid="Terminal permission summary">
          {permission.summary}
        </pre>
      )}
      {permission.reason && (
        <div className="reason-line orange" data-testid="Terminal permission reason">
          <span className="reason-icon" aria-hidden="true">!</span>
          <span className="grow">{permission.reason}</span>
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="small"
          title={t("Refuse it — Claude Code is told you denied it in ReviewGate and goes on without it")}
          onClick={() => answer(false)}
          data-testid="Terminal permission deny"
        >
          {t("Deny")}
        </button>
        <button
          type="button"
          className="small primary"
          title={t("Allow this one call — to always allow it, answer in the terminal instead")}
          onClick={() => answer(true)}
          data-testid="Terminal permission allow"
        >
          {t("Allow once")}
        </button>
      </div>
    </div>
  );
}

/**
 * [거부] / [한 번 허용]: `terminal_permission_response`. Answered in the terminal first (`permission_gone`, the card goes
 * with the next state) is only logged; any other refusal is a banner.
 */
export async function answerTerminalPermission(sessionId: string, requestId: string, allow: boolean): Promise<void> {
  try {
    await engineRequest({ type: "terminal_permission_response", sessionId, requestId, allow });
  } catch (e) {
    const r = refusalOf(e);
    useStore.setState((st) => ({ logs: [...st.logs, `[warn] terminal_permission_response: ${r.error}`].slice(-500) }));
    if (r.code === "permission_gone") return;
    const message = refusalMessage(r);
    useStore.setState({ lastError: message, errorBanner: { message, scope: "session", fatal: false } });
  }
}
