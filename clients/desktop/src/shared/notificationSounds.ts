/**
 * docs/PROTOCOL.md §39.7 (Windows): each kind of notification has its own sound, so they are told apart by ear — the Mac's
 * `NotificationSoundCategory` and its picks, without `appUpdate` (this client posts no OS notification for an update; its
 * banner in the window says it). A pick is "default" (Windows' own notification sound, the toast's), "none", or one of
 * Windows' sounds in %SystemRoot%\Media by name ("tada" for tada.wav), which ReviewGate plays itself. Pure: main plays,
 * Settings picks.
 */
import type { NotifyKind } from "./ipc";

export const SOUND_CATEGORIES = ["permission", "question", "turnFinished", "error"] as const;
export type SoundCategory = (typeof SOUND_CATEGORIES)[number];
/** `AppSettings.notificationSounds`: the pick per category (absent: its default). */
export type NotificationSounds = Partial<Record<SoundCategory, string>>;

/** The category of a notification (the Mac's `NotificationSoundCategory(event:)`); `stopped`: a finished turn with a stop reason. */
export function soundCategoryOf(kind: NotifyKind, stopped = false): SoundCategory {
  switch (kind) {
    case "permission":
    case "plan":
      return "permission";
    case "question":
    case "peer_message":
      return "question";
    case "error":
      return "error";
    case "turn_done":
      return stopped ? "error" : "turnFinished";
    case "side_answer":
    case "agents_done":
      return "turnFinished";
  }
}

/**
 * Distinct out of the box, as the Mac's Glass / Purr / Hero / Basso: a calendar chime for what blocks Claude, the message
 * sound for a question, the fanfare for finished work, the critical stop for an error.
 */
export const DEFAULT_SOUNDS: Record<SoundCategory, string> = {
  permission: "Windows Notify Calendar",
  question: "Windows Notify Messaging",
  turnFinished: "tada",
  error: "Windows Critical Stop",
};

/** The file Windows plays for a notification by default — what ▶ plays for "default". */
export const WINDOWS_NOTIFICATION_SOUND = "Windows Notify System Generic";

/** A pick the renderer may store: "default", "none" or a sound's name (no path, no extension). */
export function isSoundChoice(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 120 && !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(v) && !v.includes("..");
}

/** The pick for `category` (its default until one is picked). */
export function soundChoice(settings: { notificationSounds?: NotificationSounds }, category: SoundCategory): string {
  const v = settings.notificationSounds?.[category];
  return isSoundChoice(v) ? v : DEFAULT_SOUNDS[category];
}

/** What a notification of `category` plays: null while notifications or "Play a sound" are off, or "none" is picked. */
export function soundToPlay(settings: { notifications?: boolean; notificationSound?: boolean; notificationSounds?: NotificationSounds }, category: SoundCategory): string | null {
  if (settings.notifications === false || settings.notificationSound === false) return null;
  const pick = soundChoice(settings, category);
  return pick === "none" ? null : pick;
}

/** The sounds of a folder's file names: each `.wav` by name without its extension, sorted (name → its file). */
export function soundFilesOf(files: readonly string[]): Map<string, string> {
  const named = files
    .filter((f) => /\.wav$/i.test(f) && !f.startsWith("."))
    .map((f) => [f.slice(0, -4), f] as const)
    .filter(([name]) => isSoundChoice(name) && name !== "default" && name !== "none");
  named.sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
  return new Map(named);
}

/**
 * No sound storms: one sound per category every `minimumMs`, over every window (the Mac's `NotificationSoundGate`) —
 * five windows finishing together sound once.
 */
export class SoundGate {
  private last = new Map<SoundCategory, number>();
  constructor(
    private readonly minimumMs = 2000,
    private readonly now: () => number = Date.now,
  ) {}
  admits(category: SoundCategory): boolean {
    const t = this.now();
    const prev = this.last.get(category);
    if (prev !== undefined && t - prev < this.minimumMs) return false;
    this.last.set(category, t);
    return true;
  }
}
