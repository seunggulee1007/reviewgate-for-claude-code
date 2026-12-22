/**
 * §85.9 / §85.10 on Windows — ESLint's consent: the header's ESLint button asks "이 프로젝트의 ESLint를 실행할까요?", 허용 sends
 * `lint_consent` (the engine's new state then says `allowed`, and diagStore.followLint asks about the shown files again),
 * Settings takes it back. Never asked by itself: only the button asks. An older engine (`unknown_command`) hides the button.
 */
import { create } from "zustand";
import { engineRequest, refusalOf } from "../engineRequest";
import { refusalMessage } from "../errorCodes";
import { useStore } from "../store";
import { showToast } from "../toast";

type LintConsentState = {
  /** The project the question is about: another one open shows none. */
  root: string;
  /** "이 프로젝트의 ESLint를 실행할까요?" is open. */
  asking: boolean;
  /** The consent on its way. */
  busy: boolean;
  /** `lint_consent` was refused `unknown_command`: no ESLint button in this window. */
  unsupported: boolean;
};

export const useLintConsent = create<LintConsentState>(() => ({ root: "", asking: false, busy: false, unsupported: false }));
const set = useLintConsent.setState;

type Bridge = Parameters<typeof engineRequest>[1];
let bridge: Bridge | undefined;
/** The engine's bridge (a test's own). */
export function setLintBridge(b: Bridge | undefined): void {
  bridge = b;
}

const rootNow = () => useStore.getState().state.project?.root ?? "";

/** The ESLint button: the question opens. */
export function askLintConsent(): void {
  set({ asking: true, root: rootNow() });
}

async function consent(allow: boolean): Promise<boolean> {
  try {
    await engineRequest({ type: "lint_consent", allow }, bridge);
    return true;
  } catch (e) {
    const r = refusalOf(e);
    if (r.code === "unknown_command") set({ unsupported: true, asking: false });
    else showToast(refusalMessage(r));
    return false;
  }
}

/** Another project is open (diagEditor.ts follows the engine's state): an open question was about the one before — it closes. */
export function followLintRoot(root: string): void {
  const s = useLintConsent.getState();
  if (s.asking && s.root !== root) set({ asking: false });
}

/** The question's answer: 허용 sends the consent; 취소 only closes it. */
export async function answerLintConsent(allow: boolean): Promise<void> {
  if (!allow) return set({ asking: false });
  set({ busy: true });
  const ok = await consent(true);
  set({ busy: false, ...(ok ? { asking: false } : {}) });
}

/** 허용 취소 (Settings): ESLint no longer runs for the open project; its marks go with the engine's state that says so. */
export async function revokeLintConsent(): Promise<void> {
  await consent(false);
}

/** For tests: a fresh window. */
export function resetLintConsent(): void {
  set({ root: "", asking: false, busy: false, unsupported: false });
}
