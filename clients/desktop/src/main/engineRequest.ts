/**
 * `rg:request` with the refusal details of docs/PROTOCOL.md §19.6: `ReviewEngine.request` rejects with
 * a bare `Error(result.error)`, so the `code` / `paths` of the failed `result` are picked up from the
 * engine's own event stream (the engine emits the `result` synchronously right after rejecting).
 */
import type { EditBlock, EngineCommand, EngineEvent, PartialSeries, ReplyFor } from "@reviewgate/engine";

export type EngineLike = {
  request<C extends EngineCommand>(cmd: C): Promise<ReplyFor<C>>;
  on(listener: (ev: EngineEvent) => void): () => void;
};

/** What `rg:request` hands the preload: the reply, or `{__error, __code?, __paths?, __partial?, __version?, __reason?}` (the last two: §83 `save_file`). */
export type RequestFailure = { __error: string; __code?: string; __paths?: string[]; __partial?: PartialSeries; __version?: string; __reason?: EditBlock };

export async function requestWithDetails<C extends EngineCommand>(engine: EngineLike, cmd: C): Promise<ReplyFor<C> | RequestFailure> {
  const failed: { error: string; code?: string; paths?: string[]; partial?: PartialSeries; version?: string; reason?: EditBlock }[] = [];
  const off = engine.on((ev) => {
    if (ev.type === "result" && !ev.ok) failed.push(ev);
  });
  try {
    return await engine.request(cmd);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Concurrent requests may fail too; the one with this exact text is ours (same text ⇒ same code).
    const hit = failed.find((f) => f.error === message);
    return {
      __error: message,
      ...(hit?.code ? { __code: hit.code } : {}),
      ...(hit?.paths ? { __paths: [...hit.paths] } : {}),
      ...(hit?.partial ? { __partial: hit.partial } : {}),
      ...(hit?.version ? { __version: hit.version } : {}),
      ...(hit?.reason ? { __reason: hit.reason } : {}),
    };
  } finally {
    off();
  }
}
