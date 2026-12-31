/**
 * Generic confirm (the Mac app's `.alert`): title, message, one primary/destructive action and Cancel.
 * MARK: polish p-ui-kit — P1-chrome-32 / P2-review-37: a destructive one (`danger`: reject, revert, remove) opens with
 * Cancel focused, so Return or Space never runs it by itself — Tab reaches the red button; any other keeps its action
 * focused, as before. A consent to run the project's own code (`consent`: its build, its ESLint) opens on Cancel too, its
 * button blue (it undoes nothing) but no default either: neither Return, Space nor Ctrl+Enter grants it by itself.
 */
import type { ReactNode } from "react";
import { t } from "../../i18n";
import { Modal } from "../Menu";
import "./dialogs.css";

export function ConfirmDialog(props: {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  consent?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
}) {
  const cancelFirst = props.danger === true || props.consent === true;
  return (
    <Modal title={props.title} onClose={props.busy ? undefined : props.onCancel} testId={props.testId ?? "Confirm dialog"}>
      <div className="message">{props.message}</div>
      <div className="actions">
        {props.busy && <span className="spinner" />}
        <span className="spacer" />
        <button type="button" onClick={props.onCancel} disabled={props.busy} autoFocus={cancelFirst} data-testid="Cancel">{props.cancelLabel ?? t("Cancel")}</button>
        <button
          type="button"
          className={props.danger ? "danger" : "primary"}
          autoFocus={!cancelFirst}
          data-no-default={props.consent === true ? "" : undefined}
          disabled={props.busy}
          onClick={props.onConfirm}
          data-testid={props.confirmLabel}
        >
          {props.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
