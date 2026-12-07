/**
 * §79.7 (docs/PROTOCOL.md): the Changes list's order. "추천 순서" — the guide's `order` — is the list's order while the round's
 * guide has one, unless the user picked another order since the round began (kept in memory for the round, keyed by
 * `gate.turnStartTree`); without one the saved order (risky first / git order / used code first, localStorage as before)
 * applies. One menu names the active order in the sidebar's list header and the terminal drawer's (components/OrderMenu.tsx);
 * ⌘] / ⌘[ and the move after a verdict follow it (`displayOrder` takes `suggestedNow`). Pure but for the round's pick.
 */
import type { GateState } from "@reviewgate/engine";
import { create } from "zustand";
import { t } from "./i18n";
import type { MenuItem } from "./components/Menu";

export type ListOrder = "suggested" | "risk" | "git" | "uses";
export type SavedOrder = Exclude<ListOrder, "suggested">;
export type RoundPick = { round: string | null; picked: ListOrder | null };

/** The order the user picked this round (`round`: the `turnStartTree` it was picked in) — memory only. */
export const useRoundOrder = create<RoundPick & { pick(round: string | null, order: ListOrder): void }>((set) => ({
  round: null,
  picked: null,
  pick: (round, picked) => set({ round, picked }),
}));

/** The guide's suggested order, read leniently (paths, each once); [] none — an older engine sends no `guide`. */
export function guideOrder(gate: Pick<GateState, "guide"> | null | undefined): string[] {
  const order: unknown = gate?.guide?.order;
  if (!Array.isArray(order)) return [];
  return [...new Set(order.filter((p): p is string => typeof p === "string" && p.length > 0))];
}

/** The saved order the two remembered switches spell. */
export function savedOrder(riskFirst: boolean, uses: boolean): SavedOrder {
  return uses ? "uses" : riskFirst ? "risk" : "git";
}

/** The list's order now. */
export function activeOrder(gate: Pick<GateState, "guide" | "turnStartTree">, riskFirst: boolean, uses: boolean, pick: RoundPick): ListOrder {
  const saved = savedOrder(riskFirst, uses);
  if (guideOrder(gate).length === 0) return saved;
  const picked = pick.round === (gate.turnStartTree ?? null) ? pick.picked : null;
  return picked !== null && picked !== "suggested" ? saved : "suggested";
}

/** The guide's order when it is the list's order now — what `sortForList` / `displayOrder` take; null: the saved order. */
export function suggestedNow(gate: Pick<GateState, "guide" | "turnStartTree">, riskFirst: boolean, uses: boolean, pick: RoundPick = useRoundOrder.getState()): string[] | null {
  return activeOrder(gate, riskFirst, uses, pick) === "suggested" ? guideOrder(gate) : null;
}

export function orderLabel(order: ListOrder): string {
  switch (order) {
    case "suggested":
      return t("Suggested order");
    case "risk":
      return t("Risk first");
    case "git":
      return t("Git order");
    case "uses":
      return t("Used code first");
  }
}

/** The menu button's tooltip: the active order, and that a click changes it. */
export function orderHelp(order: ListOrder): string {
  switch (order) {
    case "suggested":
      return t("Suggested by AI — click to change");
    case "risk":
      return t("Risky files first, ties in git order — click to change");
    case "git":
      return t("In git order — click to change");
    case "uses":
      return t("Code other files use comes before them — click to change");
  }
}

function orderItemHelp(order: ListOrder): string {
  switch (order) {
    case "suggested":
      return t("The reading order the AI suggests for this round's files; the rest follow, risky first");
    case "risk":
      return t("Files with risk badges first; ties keep git order");
    case "git":
      return t("The order git lists the files in");
    case "uses":
      return t("Code other files use comes before them");
  }
}

/**
 * The orders, the active one checked: 추천 순서 only while the guide has an order, then 위험 우선, git 순서, 쓰이는 코드 먼저.
 * Mechanical-only files go last in every one (§81.2) — the footer says so.
 */
export function orderMenuItems(active: ListOrder, hasGuideOrder: boolean, choose: (order: ListOrder) => void): MenuItem[] {
  const orders: ListOrder[] = hasGuideOrder ? ["suggested", "risk", "git", "uses"] : ["risk", "git", "uses"];
  return [
    { kind: "head", label: t("Order") },
    ...orders.map((o): MenuItem => ({ kind: "item", label: orderLabel(o), checked: o === active, title: orderItemHelp(o), onClick: () => choose(o), testId: `Order ${o}` })),
    { kind: "footer", label: t("Files with only imports, whitespace or generated changes come last") },
  ];
}
