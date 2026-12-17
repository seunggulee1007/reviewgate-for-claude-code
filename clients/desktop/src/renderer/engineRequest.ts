/**
 * Engine requests with the refusal details of docs/PROTOCOL.md §19.6. A refused command rejects with an
 * `EngineRefusal`: `message` is still the engine's `error` text (what older code parses), `code` the stable id
 * (the leading word of `error` when the engine sent none), `paths` the files a refusal is about.
 */
import type { EditBlock, EngineCommand, PartialSeries, ReplyFor } from "@reviewgate/engine";
import type { RGBridge } from "../shared/ipc";

export class EngineRefusal extends Error {
  readonly code: string;
  /** The engine sent no code: it may have stopped before it answered (§83.2: a save is then neither done nor refused). */
  readonly unanswered: boolean;
  readonly paths?: string[];
  /** §53: what a `commit_series` that stopped in the middle made (on its `commit_failed` refusal). */
  readonly partial?: PartialSeries;
  /** §83: the version on disk now (`file_changed_on_disk`) / why the file cannot be edited (`file_not_editable`). */
  readonly version?: string;
  readonly reason?: EditBlock;
  constructor(message: string, code?: string, paths?: string[], partial?: PartialSeries, save: { version?: string; reason?: EditBlock } = {}) {
    super(message);
    this.name = "EngineRefusal";
    this.code = code ?? leadingCode(message);
    this.unanswered = code === undefined;
    if (paths) this.paths = paths;
    if (partial) this.partial = partial;
    if (save.version) this.version = save.version;
    if (save.reason) this.reason = save.reason;
  }
}

/** The engine's own rule (engine/src/errors.ts `refusalCode`): the leading `snake_case` word, else `refused`. */
export function leadingCode(message: string): string {
  const m = /^([a-z][a-z0-9_]*)(?::|$)/.exec(message);
  return m ? m[1]! : "refused";
}

/** `{code, error, detail, paths}` (and a save's `version` / `reason`, §83) of anything a request rejected with (an `EngineRefusal` or a plain Error). */
export function refusalOf(e: unknown): { code: string; error: string; detail: string; paths?: string[]; version?: string; reason?: EditBlock } {
  const error = e instanceof Error ? e.message : String(e);
  const code = e instanceof EngineRefusal ? e.code : leadingCode(error);
  const detail = error.startsWith(`${code}:`) ? error.slice(code.length + 1) : "";
  if (!(e instanceof EngineRefusal)) return { code, error, detail };
  return { code, error, detail, ...(e.paths ? { paths: e.paths } : {}), ...(e.version ? { version: e.version } : {}), ...(e.reason ? { reason: e.reason } : {}) };
}

type Bridge = Pick<RGBridge, "request"> & Partial<Pick<RGBridge, "requestDetailed">>;

/** `window.rg.request` that keeps `code` / `paths` (falls back to plain `request` on a bridge without `requestDetailed`). */
export async function engineRequest<C extends EngineCommand>(cmd: C, bridge: Bridge = window.rg): Promise<ReplyFor<C>> {
  if (typeof bridge.requestDetailed !== "function") return bridge.request(cmd);
  const r = await bridge.requestDetailed(cmd);
  if (!r.ok) throw new EngineRefusal(r.error, r.code, r.paths, r.partial, r);
  return r.reply;
}
