import type { GitCheckpoint } from "../../src/git/checkpoint.js";

/** Holds the checkpoint's next diff open: `reached` once it was asked for (the snapshot before it is taken), then it waits for `release`. */
export function holdNextDiff(cp: GitCheckpoint): { reached: Promise<void>; release: () => void } {
  const changes = cp.changes.bind(cp);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  cp.changes = async (...args) => {
    cp.changes = changes;
    reach();
    await held;
    return await changes(...args);
  };
  return { reached, release };
}
