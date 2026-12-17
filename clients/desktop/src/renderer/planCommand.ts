/**
 * MARK: b-slash — docs/PROTOCOL.md §56.5 `/plan [description]` in a classic chat, as on the Mac (Core
 * AppState+PlanCommand.swift): plan mode as the mode menu picks it, then the description — only while the session runs plan
 * mode, so it is never queued (the queue goes on after a plan was approved, outside plan mode). What cannot go out now goes
 * back into the message box it was taken from. The store and the box come as arguments (Composer.tsx): unit-tested.
 */
import type { SendAttachment } from "@reviewgate/engine";
import type { ComposerChips } from "./composerBridge";
import { t } from "./i18n";
import { queueHoldText } from "./reviewFirst";
import type { ModePick } from "./storeAutoMode";
import { isFirstIdentification } from "./workSafety";

/** What a message box holds: its text and chips. */
export type BoxDraft = { text: string; chips: ComposerChips };
/** What `/plan` took from the box at Enter; `key`: the draft key of its chat (`chatDraftKey`). */
export type TakenDraft = BoxDraft & { key: string | null };

/** The session as it is when asked. */
export type PlanFacts = {
  open: boolean;
  starting: boolean;
  /** A turn runs or its changes are being collected. */
  turn: boolean;
  reverting: boolean;
  canSend: boolean;
  /** A turn of ours runs in the chat shown (`steerPossible`). */
  canSteer: boolean;
  /** The answer to a plan is on its way: what follows runs outside plan mode. */
  answeringPlan: boolean;
};

export type PlanStore = {
  now(): PlanFacts;
  pick(): Promise<ModePick>;
  /** §64: the message would wait in the queue until the review is done. */
  holds(text: string): boolean;
  /** Null once it went out, else why not. */
  send(how: "send" | "steer", text: string, extras: { mentions: string[]; attachments: SendAttachment[]; model?: string }): Promise<string | null>;
};

export type PlanBox = {
  /** What the box holds now and for which chat; null: no box is on screen. */
  shown(): TakenDraft | null;
  show(draft: BoxDraft): void;
  /** The one-message model (§43.4): taken by a message of its own, not by one that goes into the turn. */
  model(): string | null;
  modelUsed(model: string): void;
  say(why: string): void;
  /** Keeps `text` in the prompt history. */
  remember(text: string): void;
};

/** The drafts kept for chats that are not shown; `note`: why one came back, said when its box is on screen again. */
export type KeptDrafts = { load(key: string): BoxDraft; save(key: string, draft: BoxDraft): void; note(key: string, why: string): void };

export const NO_CHIPS: ComposerChips = { mentions: [], mentionDirs: {}, images: [] };

const turnText = () => t("The running turn can't take this — send it again when the turn ends");
const changedText = () => t("The chat or its mode changed before plan mode was on — nothing was sent");
export const planNoSessionText = () => t("The permission mode can be picked once the session has started");

/** Picks plan mode, then sends `description` with the taken chips; what did not go out is given back with why. */
export async function runPlanCommand(description: string, taken: TakenDraft, store: PlanStore, box: PlanBox, kept: KeptDrafts): Promise<void> {
  const why = await planned(description, taken, store, box);
  if (why === null) return;
  if (why !== "") {
    if (box.shown() !== null || taken.key === null) box.say(why);
    else kept.note(taken.key, why);
  }
  giveBack(taken, box, kept);
}

/** Null: done. Else why nothing went out ("": the banner says it already). */
async function planned(description: string, taken: TakenDraft, store: PlanStore, box: PlanBox): Promise<string | null> {
  if (!store.now().open) return planNoSessionText();
  const pick = await store.pick();
  if (pick === "refused") return store.now().open ? "" : planNoSessionText();
  if (pick === "overtaken") return changedText();
  if (description === "") return null; // on, or the mode line says it waits
  const s = store.now();
  if (pick === "waits") {
    return s.starting || s.reverting ? t("Plan mode starts once the session is ready — send this again then") : t("Plan mode starts when this turn ends — send this again then");
  }
  if (!belongs(taken, box.shown())) return changedText();
  if (s.answeringPlan) return turnText();
  const { mentions, images } = taken.chips;
  if (s.canSend) {
    if (store.holds(description)) return queueHoldText();
    const model = box.model();
    const why = await store.send("send", description, { mentions, attachments: images.map((i) => i.attachment), ...(model ? { model } : {}) });
    if (why !== null) return why;
    if (model) box.modelUsed(model);
  } else if (s.canSteer && images.length === 0) {
    if ((await store.send("steer", description, { mentions, attachments: [] })) !== null) return turnText();
  } else {
    return s.turn ? turnText() : t("Claude can't take a message right now");
  }
  box.remember(description);
  return null;
}

/**
 * Puts what was taken back into the chat it came from — the box when it shows that chat, else its kept draft — each part
 * only where nothing new is. A text that finds the user's new one stays in the prompt history.
 */
function giveBack(taken: TakenDraft, box: PlanBox, kept: KeptDrafts): void {
  const shown = box.shown();
  if (shown && belongs(taken, shown)) return box.show(filled(shown, taken, box));
  if (taken.key === null) return box.remember(taken.text);
  kept.save(taken.key, filled(kept.load(taken.key), taken, box));
}

function filled(into: BoxDraft, taken: BoxDraft, box: PlanBox): BoxDraft {
  if (into.text !== "" && taken.text !== "") box.remember(taken.text);
  const mentions = into.chips.mentions.length > 0 ? into.chips : taken.chips;
  return {
    text: into.text !== "" ? into.text : taken.text,
    chips: { mentions: mentions.mentions, mentionDirs: mentions.mentionDirs, images: into.chips.images.length > 0 ? into.chips.images : taken.chips.images },
  };
}

/** The box shows the chat the draft was taken from — or the first one the engine reported for it since. */
const belongs = (taken: TakenDraft, shown: TakenDraft | null): boolean =>
  shown !== null && (shown.key === taken.key || isFirstIdentification(taken.key, shown.key));
