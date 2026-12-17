import type { EditBlock, PartialSeries } from "./protocol.js";

/**
 * A guard/validation refusal: replies `result{ok:false}` without an `error` event (Swift's silent `guard … else { return }`).
 * `code` is the stable, localizable id clients switch on (docs/PROTOCOL.md "Error and refusal codes"); it defaults to the
 * message's leading `snake_case` word (`file_changed_since_review:a.txt` → `file_changed_since_review`).
 */
export class CommandRefused extends Error {
  readonly code: string;
  /** Paths the refusal is about (e.g. every file a `reject_all` would have overwritten). */
  readonly paths?: string[];
  /** §53: the commits a `commit_series` made before it failed. */
  readonly partial?: PartialSeries;
  /** §83: the version on disk now (`file_changed_on_disk`), why the file is read-only here (`file_not_editable`). */
  readonly version?: string;
  readonly reason?: EditBlock;

  constructor(message: string, opts: { code?: string; paths?: string[]; partial?: PartialSeries; version?: string; reason?: EditBlock } = {}) {
    super(message);
    this.name = "CommandRefused";
    this.code = opts.code ?? refusalCode(message);
    if (opts.paths) this.paths = opts.paths;
    if (opts.partial) this.partial = opts.partial;
    if (opts.version) this.version = opts.version;
    if (opts.reason) this.reason = opts.reason;
  }
}

/** The leading `snake_case` word of a refusal / error message; `refused` when there is none. */
export function refusalCode(message: string): string {
  const m = /^([a-z][a-z0-9_]*)(?::|$)/.exec(message);
  return m ? m[1]! : "refused";
}

/** The `code` / `paths` a failed command's `result` carries: a refusal's own, else `command_failed`. */
export function refusalFields(e: unknown): { code: string; paths?: string[]; partial?: PartialSeries; version?: string; reason?: EditBlock } {
  if (e instanceof CommandRefused) {
    return { code: e.code, ...(e.paths ? { paths: e.paths } : {}), ...(e.partial ? { partial: e.partial } : {}), ...(e.version ? { version: e.version } : {}), ...(e.reason ? { reason: e.reason } : {}) };
  }
  return { code: "command_failed" };
}
