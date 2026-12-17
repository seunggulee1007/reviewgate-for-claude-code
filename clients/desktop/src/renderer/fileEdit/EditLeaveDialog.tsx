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
  const { answer, saving } = asking;
  const { name } = splitPath(path);
  return (
    <Modal title={saving ? t("Saving {0}…", name) : t("Save your changes to {0}?", name)} onClose={() => answer("cancel")} dismissOnBackdrop={false} testId="Unsaved edit dialog">
      <div className="message">{saving ? t("It may be waiting for a commit or a push to finish. If you don't wait, your changes may or may not be saved.") : t("What you changed is lost if you don't save it.")}</div>
      <div className="actions">
        {saving && <span className="spinner" />}
        <button type="button" className="danger" onClick={() => answer("discard")} data-testid="Discard edit">
          {saving ? t("Don't wait") : t("Discard")}
        </button>
        <span className="spacer" />
        {/* Saving: the focus moves here when the Save button goes. */}
        <button key={String(saving)} type="button" autoFocus={saving} onClick={() => answer("cancel")} data-testid="Keep editing">
          {t("Cancel")}
        </button>
        {!saving && (
          <button type="button" className="primary" autoFocus onClick={() => answer("save")} data-testid="Save edit">
            {t("Save")}
          </button>
        )}
      </div>
    </Modal>
  );
}
