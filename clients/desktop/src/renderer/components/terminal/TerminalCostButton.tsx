/**
 * §57.13 / §57.17 (as the Mac's `TerminalCostButton`): Claude Code's cost so far in this conversation and the context used,
 * from its status line; a click shows the model, the numbers and ReviewGate's own cost of the reviewed turns.
 */
import { useRef, useState } from "react";
import type { TerminalStatus } from "@reviewgate/engine";
import { t } from "../../i18n";
import { useStore } from "../../store";
import { terminalCostAccessible, terminalCostLabel } from "../../terminalCost";
import { AnchoredPopover } from "../chat/HudPopovers";
import "../chat/cost.css";

export function TerminalCostButton({ status }: { status: TerminalStatus }) {
  const reviewed = useStore((s) => s.state.hud.sessionCostUSD);
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const label = terminalCostLabel(status);
  if (!label) return null;
  const model = status.modelName ?? status.model;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="plain small num"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={terminalCostAccessible(status)}
        title={t("Claude Code's cost so far in this conversation and how much of its context is used, from its status line — click for details")}
        onClick={() => setOpen((o) => !o)}
        data-testid="Terminal chat cost"
      >
        {label}
      </button>
      {open && (
        <AnchoredPopover anchor={ref.current} onClose={() => setOpen(false)} className="hud-cost-popover" testId="Terminal chat cost details" width={300}>
          <div className="bold">{t("Claude Code's status line")}</div>
          <div className="terminal-cost-grid">
            {model && (
              <>
                <span className="muted">{t("Model")}</span>
                <span className="num">{model}</span>
              </>
            )}
            {status.costUsd != null && (
              <>
                <span className="muted">{t("This conversation")}</span>
                <span className="num">${status.costUsd.toFixed(4)}</span>
              </>
            )}
            {status.contextTokens != null && status.contextWindow != null && (
              <>
                <span className="muted">{t("Context")}</span>
                <span className="num">{t("{0} of {1} tokens", status.contextTokens.toLocaleString(), status.contextWindow.toLocaleString())}</span>
              </>
            )}
            <span className="muted">{t("Reviewed turns")}</span>
            <span className="num">${reviewed.toFixed(4)}</span>
          </div>
          <div className="tiny muted">{t("Claude Code's own estimates, not a bill. Reviewed turns: what the turns ReviewGate reviewed in this chat cost.")}</div>
        </AnchoredPopover>
      )}
    </>
  );
}
