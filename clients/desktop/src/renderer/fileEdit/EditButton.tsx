/**
 * §83 — the ways into the editor: the "Edit" button of the diff's and the project file view's header (Ctrl+E), and a line's
 * "Edit here". A file that cannot be edited keeps the button, off, with the reason in its tooltip — Open in Editor is
 * beside it.
 */
import { useEffect, useRef } from "react";
import type { ChangedFileState, ProjectFileEdit } from "@reviewgate/engine";
import { ReasonButton } from "../components/common/ReasonButton";
import type { LineMenuItem } from "../components/diff/LineMenu";
import { t } from "../i18n";
import { useStore, type ReviewDiff } from "../store";
import { isTerminalTarget } from "../terminal/terminalKeys";
import { editOffReason, isEditPress, type EditOrigin } from "./editModel";
import { askEditable, beginEdit, useFileEdit } from "./editStore";

function EditButton(props: { path: string; origin: EditOrigin; reason: string | null; fallbackLine: number; onNear?: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  const press = () => ref.current?.querySelector("button")?.click();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isEditPress(e, e.target as HTMLElement | null) || e.defaultPrevented || e.repeat || useStore.getState().dialog || isTerminalTarget(e.target)) return;
      e.preventDefault();
      press();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const edit = () => {
    const pane = ref.current?.closest(".pane") ?? null;
    void import("./lineOnScreen").then((m) => beginEdit({ path: props.path, origin: props.origin, line: m.lineOnScreen(pane, props.path, props.fallbackLine) }));
  };
  return (
    <span ref={ref} className="edit-button" onPointerEnter={props.onNear} onFocus={props.onNear}>
      <ReasonButton className="small" reason={props.reason} onClick={edit} title={t("Edit this file here (⌘E)")} data-testid="Edit file">
        {t("Edit")}
      </ReasonButton>
    </span>
  );
}

const keyOf = (root: string, file: Pick<ChangedFileState, "path" | "blob" | "status">) => `${root}\u0000${file.path}\u0000${file.blob ?? file.status}`;

/** Why the review's file cannot be edited now (null: it can, or it is not known yet). `diff`: the one on screen. */
function reviewFileReason(root: string, file: ChangedFileState | undefined, known: { key: string; edit: ProjectFileEdit | undefined | null } | null, diff: ReviewDiff | null): string | null {
  if (!file) return null;
  const edit = known?.key === keyOf(root, file) ? known.edit : null;
  return editOffReason({ deleted: file.status === "D", edit: edit === null && diff?.newPath === file.path && diff.isBinary ? { blocked: "binary" } : edit });
}

/**
 * The review's selected file. Whether it can be edited is asked when the pointer or the focus comes to the button — the
 * reply is the whole file, too much for every file that is only looked at; a press before it says the reason as a toast.
 */
export function EditReviewFile({ file, line }: { file: ChangedFileState; line: number }) {
  const root = useStore((s) => s.state.project?.root ?? "");
  const known = useFileEdit((s) => s.known);
  const diff = useStore((s) => s.selectedDiff);
  const reason = reviewFileReason(root, file, known, diff);
  return <EditButton path={file.path} origin="review" reason={reason} fallbackLine={line} onNear={() => void (reason === null && askEditable(file.path, keyOf(root, file)))} />;
}

/** The project file view's file: its reply said whether it can be edited. */
export function EditProjectFile({ path, edit, line }: { path: string; edit: ProjectFileEdit | undefined; line: number }) {
  return <EditButton path={path} origin="file" reason={editOffReason({ edit })} fallbackLine={line} />;
}

/** "Edit here" in a review diff's line menu, at `line` of the file now (null: the row names none). */
export function editHereItem(path: string | undefined, line: number | null): LineMenuItem[] {
  if (!path || line === null) return [];
  const { state, selectedDiff } = useStore.getState();
  const reason = reviewFileReason(state.project?.root ?? "", state.changedFiles.find((f) => f.path === path), useFileEdit.getState().known, selectedDiff);
  return [{ label: t("Edit here"), title: reason ?? t("Edit the whole file, starting at this line"), disabled: reason !== null, testId: "Edit here", onClick: () => beginEdit({ path, line, origin: "review" }) }];
}
