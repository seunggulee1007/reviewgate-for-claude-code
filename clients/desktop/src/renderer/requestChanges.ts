/**
 * Flow sweep 3.1: the composer's Request changes takes the typed text alone — diff notes are optional (docs/PROTOCOL.md
 * `request_changes`, `gate.canRequestChangesWithText`). With notes it is the request as before (the text goes after them);
 * with no note it is on while the box holds text and the engine can take a text-only request. An engine before the
 * sweep has no `canRequestChangesWithText` (read as false): the button stays notes-only there.
 */
import type { GateState } from "@reviewgate/engine";
import { t } from "./i18n";

export type RequestChangesButton = {
  enabled: boolean;
  /** The button's label: the unsent note count when there are notes, else plain "Request changes". */
  label: string;
  /** The tooltip — when off, why (never empty). */
  title: string;
};

export function requestChangesButton(
  gate: Pick<GateState, "canRequestChanges" | "canRequestChangesWithText">,
  o: { notes: number; text: string; reason: string | null },
): RequestChangesButton {
  const hasText = o.text.trim().length > 0;
  const withText = gate.canRequestChangesWithText === true;
  const enabled = o.notes > 0 ? gate.canRequestChanges : hasText && withText;
  const label = o.notes > 0 ? t("Request changes ({0})", o.notes) : t("Request changes");
  if (enabled) {
    const title = o.notes > 0
      ? t("Send your notes to Claude as requested changes on this turn's diff (⌘⇧C)")
      : t("Send what you typed to Claude as requested changes on this turn's diff (⌘⇧C)");
    return { enabled, label, title };
  }
  // Off: the gate's reason first (Claude works, the session ended…), else what is missing.
  if (o.reason !== null) return { enabled, label, title: o.reason };
  if (o.notes === 0 && !hasText) return { enabled, label, title: t("Type what Claude should change, or add a note in the diff") };
  return { enabled, label, title: t("Claude can't take a change request right now") };
}

/** Ctrl+Shift+C: request when the button would, otherwise the key only focuses the box. */
export function canRequestFromKey(gate: Pick<GateState, "canRequestChanges" | "canRequestChangesWithText">, o: { notes: number; text: string }): boolean {
  return requestChangesButton(gate, { ...o, reason: null }).enabled;
}

/** §57.14 / §57.17: why Request changes is off in a Windows terminal chat (the engine stages none there). */
export function terminalRequestChangesUnavailable(): string {
  return t("Request changes in a terminal chat works on the Mac only for now — tell Claude Code in the terminal what to change");
}
