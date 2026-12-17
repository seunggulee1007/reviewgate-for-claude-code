/** §83.7 — "Save your changes?" before anything that would replace or close the editor: save, discard or keep editing. */
import { Modal } from "../components/Menu";
import { t } from "../i18n";
import { splitPath } from "../nav/navModel";
import { useFileEdit } from "./editStore";
import "../components/dialogs/dialogs.css";

export function EditLeaveDialog() {
  const asking = useFileEdit((s) => s.asking);
  const path = useFileEdit((s) => s.session?.path ?? "");
  if (!asking) return null;
  const { answer, busy } = asking;
  return (
    <Modal title={t("Save your changes to {0}?", splitPath(path).name)} onClose={busy ? undefined : () => answer("cancel")} dismissOnBackdrop={false} testId="Unsaved edit dialog">
      <div className="message">{t("What you changed is lost if you don't save it.")}</div>
      <div className="actions">
        {busy && <span className="spinner" />}
        <button type="button" className="danger" disabled={busy} onClick={() => answer("discard")} data-testid="Discard edit">
          {t("Discard")}
        </button>
        <span className="spacer" />
        <button type="button" disabled={busy} onClick={() => answer("cancel")} data-testid="Keep editing">
          {t("Cancel")}
        </button>
        <button type="button" className="primary" autoFocus disabled={busy} onClick={() => answer("save")} data-testid="Save edit">
          {t("Save")}
        </button>
      </div>
    </Modal>
  );
}
