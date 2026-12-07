/**
 * §79.7: the Changes list's order as one menu, in the sidebar's list header and the terminal drawer's (which had no order
 * control) — it replaces the old cycling toggle. The button names the active order ("추천 순서" with "AI가 제안한 순서예요 —
 * 클릭해서 바꿔요"); one click opens the orders (listOrder.ts). A choice holds for this round; risky first / git order / used
 * code first are remembered as the toggle remembered them.
 */
import { t } from "../i18n";
import { activeOrder, guideOrder, orderHelp, orderLabel, orderMenuItems, useRoundOrder, type ListOrder } from "../listOrder";
import { useUsesFirst } from "../risk";
import { useStore } from "../store";
import { Menu } from "./Menu";

export function OrderMenu(props: { testId: string; className?: string }) {
  const gate = useStore((s) => s.state.gate);
  const riskFirst = useStore((s) => s.riskFirst);
  const uses = useUsesFirst((s) => s.on);
  const round = useRoundOrder((s) => s.round);
  const picked = useRoundOrder((s) => s.picked);
  const active = activeOrder(gate, riskFirst, uses, { round, picked });
  return (
    <Menu
      label={orderLabel(active)}
      title={orderHelp(active)}
      ariaLabel={t("Order: {0}", orderLabel(active))}
      items={orderMenuItems(active, guideOrder(gate).length > 0, (order) => chooseOrder(order, gate.turnStartTree ?? null))}
      align="right"
      className={`order-menu${active === "suggested" ? " suggested" : ""}${props.className ? ` ${props.className}` : ""}`}
      testId={props.testId}
    />
  );
}

/** A choice from the menu: kept for this round (`round`: its `turnStartTree`); the three saved orders remembered as before. */
export function chooseOrder(order: ListOrder, round: string | null): void {
  useRoundOrder.getState().pick(round, order);
  if (order === "suggested") return;
  useUsesFirst.getState().set(order === "uses");
  if (order !== "uses") useStore.getState().setRiskFirst(order === "risk");
}
