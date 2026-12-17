/**
 * §83.7 — a window closing, a quit and an update's restart ask about text the user has not saved in the file editor. The
 * page holds the text and has the question (save, discard, cancel); main only knows that there is some (`rg:unsavedEdit`)
 * and waits for the answer. No Electron here: the windows are handed in.
 */
/** A page's report of unsaved text — a new one each time: after its answer it reports again once more is typed. */
export type UnsavedEdit = { file: string };

export type EditingPage = {
  /** The page's webContents id: an answer counts from that page only. */
  id: number;
  /** The page's last report as of now; null: nothing is unsaved. */
  readonly unsaved: UnsavedEdit | null;
  send(channel: string, ...args: unknown[]): void;
  /** Brings the window forward, so the question is seen. */
  front(): void;
};

/** How long a page may take to say it heard the question; after that main asks by itself. */
export const ACK_MS = 1500;

export class EditLeaves {
  private nextId = 1;
  private readonly waiting = new Map<number, { page: number; timer: ReturnType<typeof setTimeout>; done: (ok: boolean) => void }>();

  /** `fallback`: main's own question, for a page that does not answer (it hangs) — true: close and lose the text. */
  constructor(private readonly fallback: (page: EditingPage) => Promise<boolean>) {}

  /**
   * True: nothing unsaved is left, or the user gave it up. Asks one window after the other and stops at the first Cancel.
   * `keep`: the windows are closing — a page that was told "Discard" keeps the text until it is gone, so a later Cancel
   * loses nothing. What is typed in a window after its answer, while another one is asked, is asked about again.
   */
  async leave(pages: readonly EditingPage[], keep: boolean): Promise<boolean> {
    const answered = new Map<number, UnsavedEdit | null>();
    for (;;) {
      const page = pages.find((p) => p.unsaved !== null && p.unsaved !== answered.get(p.id));
      if (!page) return true;
      if (!(await this.ask(page, keep))) return false;
      answered.set(page.id, page.unsaved);
    }
  }

  private ask(page: EditingPage, keep: boolean): Promise<boolean> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        const w = this.waiting.get(id);
        if (!w) return;
        clearTimeout(w.timer);
        this.waiting.delete(id);
        resolve(ok);
      };
      const timer = setTimeout(() => void this.fallback(page).then(done), ACK_MS);
      this.waiting.set(id, { page: page.id, timer, done });
      page.front();
      page.send("rg:leaveEdit", id, keep);
    });
  }

  /** The page heard the question: from here the user takes the time they need. */
  heard(page: number, id: unknown): void {
    const w = typeof id === "number" ? this.waiting.get(id) : undefined;
    if (w?.page === page) clearTimeout(w.timer);
  }

  answered(page: number, id: unknown, ok: unknown): void {
    const w = typeof id === "number" ? this.waiting.get(id) : undefined;
    if (w?.page === page) w.done(ok === true);
  }

  /** The page is gone (it crashed, its window closed) and its text with it: nothing is left to ask about. */
  gone(page: number): void {
    for (const w of [...this.waiting.values()]) if (w.page === page) w.done(true);
  }
}
