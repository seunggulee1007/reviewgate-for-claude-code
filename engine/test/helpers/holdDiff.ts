import type { GitCheckpoint } from "../../src/git/checkpoint.js";

type Held = { reached: Promise<void>; release: () => void };

function gate(): Held & { reach: () => void; held: Promise<void> } {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let reach!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  return { reached, release, reach, held };
}

/** Holds the checkpoint's next diff open: `reached` once it was asked for (the snapshot before it is taken), then it waits for `release`. */
export function holdNextDiff(cp: GitCheckpoint): Held {
  const changes = cp.changes.bind(cp);
  const g = gate();
  cp.changes = async (...args) => {
    cp.changes = changes;
    g.reach();
    await g.held;
    return await changes(...args);
  };
  return g;
}

/** Holds the checkpoint's next snapshot open once it has read the files: `reached` with the tree taken, returned after `release`. */
export function holdNextSnapshot(cp: GitCheckpoint): Held {
  const snapshot = cp.snapshot.bind(cp);
  const g = gate();
  cp.snapshot = async (...args) => {
    cp.snapshot = snapshot;
    const tree = await snapshot(...args);
    g.reach();
    await g.held;
    return tree;
  };
  return g;
}
