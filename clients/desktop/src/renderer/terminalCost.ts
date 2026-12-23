/**
 * §57.13 / §57.17 (as the Mac's `TerminalCostButton`): what the terminal chat's strip says of Claude Code's status line as
 * ReviewGate hears it (the statusLine tee) — the CLI's cost so far in this conversation and the context used.
 */
import type { TerminalStatus } from "@reviewgate/engine";
import { t } from "./i18n";
import { formatUSD } from "./components/chat/HUDStrip";

/** The context used, 0…100 (null without both numbers) — the Mac's `TerminalStatus.contextPercent`. */
export function contextPercent(s: TerminalStatus): number | null {
  if (s.contextTokens == null || s.contextWindow == null || s.contextWindow <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((s.contextTokens / s.contextWindow) * 100)));
}

/** The strip's words — "$0.12 · 34%"; null when the status names neither (no button then). */
export function terminalCostLabel(s: TerminalStatus): string | null {
  const parts = [s.costUsd != null ? formatUSD(s.costUsd) : null, contextPercent(s) != null ? `${contextPercent(s)}%` : null].filter((p) => p !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The button's accessible name — "Cost so far $0.12, 34 percent of the context used". */
export function terminalCostAccessible(s: TerminalStatus): string {
  const parts: string[] = [];
  if (s.costUsd != null) parts.push(t("Cost so far {0}", formatUSD(s.costUsd)));
  const percent = contextPercent(s);
  if (percent != null) parts.push(t("{0} percent of the context used", percent));
  return parts.join(", ");
}
