/**
 * Vertical drag handle between panes (M15): `onStart` at the press, then each move's x-delta and the pointer's travel since
 * the press (size from the press — paneWidths.ts — so the divider stays under the pointer), and `onEnd` on release.
 */
import { useRef } from "react";

export function Divider(props: { onDrag: (dx: number, travel: number) => void; onEnd: () => void; onStart?: () => void; testId?: string; /** its tooltip and accessible name */ label?: string }) {
  const startX = useRef(0);
  const lastX = useRef(0);
  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    startX.current = e.clientX;
    lastX.current = e.clientX;
    props.onStart?.();
    const el = e.currentTarget as HTMLElement;
    el.classList.add("dragging");
    document.body.classList.add("resizing");
    const onMove = (ev: MouseEvent) => {
      props.onDrag(ev.clientX - lastX.current, ev.clientX - startX.current);
      lastX.current = ev.clientX;
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      el.classList.remove("dragging");
      document.body.classList.remove("resizing");
      props.onEnd();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
  return <div className="divider" role="separator" aria-orientation="vertical" aria-label={props.label} title={props.label} onMouseDown={onMouseDown} data-testid={props.testId} />;
}
