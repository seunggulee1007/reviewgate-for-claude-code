import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ignoresCase } from "../src/platform/paths.js";
import { changeTimeMs } from "../src/session/provenance.js";
import { UserSaves } from "../src/session/userSaves.js";
import { makeTempDir, removeDir, write } from "./helpers/repo.js";

/**
 * docs/PROTOCOL.md §83.3: a deleted file is dated by its folder, and a save's step changes the folder too. A delete in the clock
 * tick of a step leaves the folder with the step's time: the names the folder held when the step began tell it apart.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) removeDir(d);
});

function project(...files: string[]): { root: string; dir: string } {
  const root = realpathSync(makeTempDir("rg-saves"));
  dirs.push(root);
  for (const f of files) write(root, `src/${f}`, "x\n");
  return { root, dir: join(root, "src") };
}
const timeOf = (dir: string) => changeTimeMs(lstatSync(dir));
/** When nobody but the saves changed the folder since: long before the steps. */
const WITHOUT = 1_000;

describe("§83.3 a delete in the clock tick of a save's step", () => {
  it("a file the folder held when the step began is dated by the step: the delete came during it or after it", async () => {
    const { root, dir } = project("a.txt", "b.txt");
    const saves = new UserSaves();
    const names = readdirSync(dir);
    rmSync(join(dir, "b.txt")); // the step and a call's delete in one tick: the folder has one time for both
    const step = timeOf(dir);
    saves.noteFolder(dir, WITHOUT, step, names);
    expect(await saves.changeTimes(join(dir, "b.txt"), root)).toEqual([step]);
  });

  it("one deleted before the step stays dated by the folder's last change by anyone else", async () => {
    const { root, dir } = project("a.txt", "b.txt");
    const saves = new UserSaves();
    rmSync(join(dir, "b.txt"));
    const names = readdirSync(dir);
    saves.noteFolder(dir, WITHOUT, timeOf(dir), names);
    expect(await saves.changeTimes(join(dir, "b.txt"), root)).toEqual([WITHOUT]);
  });

  it("saves in a row: by the last step it was there for", async () => {
    const { root, dir } = project("a.txt", "b.txt");
    const saves = new UserSaves();
    const first = WITHOUT + 10;
    saves.noteFolder(dir, WITHOUT, first, readdirSync(dir));
    rmSync(join(dir, "b.txt")); // in the first step's tick: the next step begins at its time
    saves.noteFolder(dir, first, timeOf(dir), readdirSync(dir));
    expect(await saves.changeTimes(join(dir, "b.txt"), root)).toEqual([first]);
  });

  it("a change by someone else between two steps starts over: what the first step saw no longer counts", async () => {
    const { root, dir } = project("a.txt", "b.txt");
    const saves = new UserSaves();
    saves.noteFolder(dir, WITHOUT, WITHOUT + 10, readdirSync(dir));
    rmSync(join(dir, "b.txt"));
    const other = WITHOUT + 20; // the delete has a time of its own: the next step begins at it
    saves.noteFolder(dir, other, timeOf(dir), readdirSync(dir));
    expect(await saves.changeTimes(join(dir, "b.txt"), root)).toEqual([other]);
  });

  it("a step that could not list the folder: what the steps before it saw no longer counts", async () => {
    const { root, dir } = project("a.txt", "b.txt");
    const saves = new UserSaves();
    const first = WITHOUT + 10;
    saves.noteFolder(dir, WITHOUT, first, readdirSync(dir));
    rmSync(join(dir, "b.txt")); // maybe in the second step, which listed nothing
    saves.noteFolder(dir, first, timeOf(dir), []);
    expect(await saves.changeTimes(join(dir, "b.txt"), root)).toEqual([WITHOUT]);
  });

  it("a folder deleted with what it held: by the name of the folder", async () => {
    const { root, dir } = project("a.txt", "sub/c.txt");
    const saves = new UserSaves();
    const names = readdirSync(dir);
    rmSync(join(dir, "sub"), { recursive: true });
    const step = timeOf(dir);
    saves.noteFolder(dir, WITHOUT, step, names);
    expect(await saves.changeTimes(join(dir, "sub", "c.txt"), root)).toEqual([step]);
  });

  it("git's spelling of the name and the disk's are one where the file system takes them as one, and only there", async () => {
    const decomposed = "한글.txt".normalize("NFD");
    const { root, dir } = project("a.txt", "b.txt", decomposed);
    const saves = new UserSaves();
    const names = readdirSync(dir);
    rmSync(join(dir, "b.txt"));
    rmSync(join(dir, decomposed));
    const step = timeOf(dir);
    saves.noteFolder(dir, WITHOUT, step, names);
    // macOS takes the two forms as one name; Windows and Linux as two, and there git's spelling is the disk's.
    expect(await saves.changeTimes(join(dir, "한글.txt".normalize("NFC")), root)).toEqual([process.platform === "darwin" ? step : WITHOUT]);
    expect(await saves.changeTimes(join(dir, decomposed), root)).toEqual([step]);
    expect(await saves.changeTimes(join(dir, "B.txt"), root)).toEqual([ignoresCase(dir) ? step : WITHOUT]);
  });

  it("the last 64 folders saves changed are remembered: in an older one the folder's time counts again, the saves' too", async () => {
    const { root, dir } = project("a.txt", "b.txt");
    const saves = new UserSaves();
    rmSync(join(dir, "b.txt")); // before the save: never the call's while the folder is remembered
    const step = timeOf(dir);
    saves.noteFolder(dir, WITHOUT, step, readdirSync(dir));
    const others = (from: number, count: number) => {
      for (let i = from; i < from + count; i++) saves.noteFolder(join(root, `other-${i}`), WITHOUT, WITHOUT + 1, []);
    };
    others(0, 63);
    saves.noteFolder(dir, step, step, readdirSync(dir)); // saved in again: the last one now
    others(63, 63);
    expect(await saves.changeTimes(join(dir, "b.txt"), root)).toEqual([WITHOUT]);
    others(126, 1);
    expect(await saves.changeTimes(join(dir, "b.txt"), root)).toEqual([step]);
  });
});
