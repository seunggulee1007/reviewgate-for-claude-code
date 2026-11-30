import { mkdir, rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { runGit } from "./exec.js";
import { parseRemoteURL } from "../pr/create.js";
import { parseTaskRef } from "../pr/task.js";

/**
 * docs/PROTOCOL.md §69 (start without a folder): the name of a new project folder made from what the user typed, a free
 * folder for it under the parent (`-2`, `-3`, … on a collision), and — for "Start from a task" — the recent projects whose
 * git remote is the task's repository. Both clients ask the engine, so the rules live here once.
 */

/** The fallback when the text holds nothing usable for a name. */
export const NEW_PROJECT_FALLBACK = "new-project";
/** A name is at most this many characters (cut at a word). */
export const PROJECT_NAME_MAX = 40;
/** At most this many words of the text make the name. */
const PROJECT_NAME_WORDS = 5;
/** Collisions try `-2` … `-<this>`. */
const MAX_SUFFIX = 99;
/** `project_match` reads at most this many folders, each with this cap. */
export const PROJECT_MATCH_MAX_PATHS = 30;
export const PROJECT_MATCH_TIMEOUT_MS = 3_000;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A Korean request's verb and filler words — "만들어줘", "해 주세요", "좀" — which name nothing (sweep 1.5). */
const KO_REQUEST_WORD =
  /^(?:만들\p{Script=Hangul}*|만드\p{Script=Hangul}*|만든|짜(?:줘|줘요|주세요|봐)|해|해줘|해줘요|해주세요|해봐|해줄래|하자|하고|줘|줘요|주세요|주라|줄래|좀|부탁\p{Script=Hangul}*|싶어|싶어요|싶다)$/u;
/** A noun + "해줘" ("구현해줘", "정리해 주세요" as one word): the noun stays when it is at least two syllables. */
const KO_DO_ENDING = /^(\p{Script=Hangul}{2,}?)(?:해주세요|해줘요|해줘|해줄래|해봐|해)$/u;

/** The jongseong (final consonant) of a Hangul syllable: 0 for none, 8 for ㄹ; null for any other character. */
function finalConsonant(syllable: string): number | null {
  const code = syllable.codePointAt(0) ?? 0;
  return code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 : null;
}

/**
 * A Korean particle at a word's end ("앱을" → "앱", "블로그를" → "블로그", "로그인에" → "로그인"), dropped only where it
 * agrees with the syllable before it — 을 / 은 / 으로 after a final consonant, 를 / 는 / 로 after none (or ㄹ for 로) — so
 * a noun that merely ends in one stays ("마을", "가을", "도로"); 를 / 는 / 로 / 와 / 과 need a two-syllable stem
 * ("결과", "사과" stay). 이 / 가 / 의 / 도 are left alone: too many nouns end in them ("고양이", "회의").
 */
function dropParticle(word: string): string {
  const chars = [...word];
  const stemOf = (n: number) => chars.slice(0, chars.length - n);
  const tail = (n: number) => chars.slice(-n).join("");
  if (chars.length >= 3 && tail(2) === "에서") return stemOf(2).join("");
  if (chars.length >= 3 && tail(2) === "으로" && (finalConsonant(chars[chars.length - 3]!) ?? 0) > 0) return stemOf(2).join("");
  if (chars.length < 2) return word;
  const last = chars[chars.length - 1]!;
  const stem = stemOf(1);
  const jong = finalConsonant(stem[stem.length - 1]!);
  if (jong === null) return word;
  if ((last === "을" || last === "은") && jong > 0) return stem.join("");
  if (last === "에") return stem.join("");
  if (stem.length >= 2 && (last === "를" || last === "는") && jong === 0) return stem.join("");
  if (stem.length >= 2 && last === "로" && (jong === 0 || jong === 8)) return stem.join("");
  if (stem.length >= 2 && ((last === "과" && jong > 0) || (last === "와" && jong === 0))) return stem.join("");
  return word;
}

/**
 * A Korean word as a folder name takes: none for a request's verb or filler, the noun of "구현해줘", the word without its
 * particle. Other scripts pass unchanged.
 */
function koreanNameWord(word: string): string {
  // Until nothing changes ("회사에서는" → "회사에서" → "회사"), so a name it made gives itself back.
  for (let current = word; ;) {
    if (!/\p{Script=Hangul}/u.test(current) || KO_REQUEST_WORD.test(current)) return KO_REQUEST_WORD.test(current) ? "" : current;
    const done = KO_DO_ENDING.exec(current);
    const next = dropParticle(done ? done[1]! : current);
    if (next === current) return current;
    current = next;
  }
}

/**
 * A short folder name from free text: its first sentence's first words (letters and digits of any script — Korean stays, without its
 * particles and the request's verb: "할 일 목록 앱을 만들어줘" → "할-일-목록-앱"), lower-cased, joined by `-`, at most 40
 * characters cut at a word; `new-project` when nothing is left. Idempotent: a name it made gives itself back, so an
 * edited name goes through the same rule.
 */
export function projectSlug(text: string): string {
  const wordsOf = (part: string) => part.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(koreanNameWord).filter(Boolean);
  // The first sentence that names something: "할 일 목록 앱을 만들어 줘. 마감일과 …" is named by its first sentence.
  const sentences = text.normalize("NFC").toLowerCase().split(/[.!?。](?=\s|$)|\n/u);
  const words = (sentences.map(wordsOf).find((w) => w.length > 0) ?? []).slice(0, PROJECT_NAME_WORDS);
  let name = "";
  for (const word of words) {
    const next = name ? `${name}-${word}` : word;
    if (next.length > PROJECT_NAME_MAX) {
      if (!name) name = [...word].slice(0, PROJECT_NAME_MAX).join("");
      break;
    }
    name = next;
  }
  if (!name) return NEW_PROJECT_FALLBACK;
  return WINDOWS_RESERVED.test(name) ? `${name}-project` : name;
}

/** The parent folder: the one given (`~` is the home folder), else `<home>/ReviewGate`. Null when it is not absolute. */
export function resolveProjectParent(parent: string | null | undefined, home: string): string | null {
  const p = (parent ?? "").trim();
  if (!p) return join(home, "ReviewGate");
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(home, p.slice(2));
  return isAbsolute(p) ? p : null;
}

/** The first of `name`, `name-2`, `name-3`, … that does not exist under `parent` (a preview; the create checks again). */
export function freeProjectPath(parent: string, name: string): string {
  for (let n = 1; n <= MAX_SUFFIX; n += 1) {
    const path = join(parent, n === 1 ? name : `${name}-${n}`);
    if (!existsSync(path)) return path;
  }
  return join(parent, `${name}-${Date.now()}`);
}

/**
 * Makes the parent (with its parents) and then the first free `name`, `name-2`, … in it — each `mkdir` is the check, so
 * two creates never take the same folder. Throws `Error("parent_not_writable:<why>")`.
 */
export async function createProjectFolder(parent: string, name: string): Promise<string> {
  try {
    await mkdir(parent, { recursive: true });
  } catch (e) {
    throw new Error(`parent_not_writable:${(e as Error).message}`);
  }
  for (let n = 1; n <= MAX_SUFFIX; n += 1) {
    const path = join(parent, n === 1 ? name : `${name}-${n}`);
    try {
      await mkdir(path);
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw new Error(`parent_not_writable:${(e as Error).message}`);
    }
  }
  throw new Error(`parent_not_writable:${name}-2 … ${name}-${MAX_SUFFIX} all exist`);
}

/** Removes the folder `createProjectFolder` made when the rest failed (only while it is still empty). */
export async function removeEmptyFolder(path: string): Promise<void> {
  await rmdir(path).catch(() => undefined);
}

/** Which repository a task names: `owner/repo` (and its host when a link gives one); null for a key, a number, text. */
export function taskRepo(text: string): { host: string | null; owner: string; repo: string } | null {
  const s = text.trim();
  const ref = parseTaskRef(s) ?? parseTaskRef(/https?:\/\/\S+/.exec(s)?.[0] ?? "");
  if (!ref?.repo) return null;
  const [owner, repo] = ref.repo.split("/") as [string, string];
  return { host: ref.host, owner, repo };
}

/** Every remote URL of the repository `path` is in (`git remote -v`); [] when it is none, or git does not answer in time (§74 reads it too). */
export async function remoteURLs(path: string): Promise<string[]> {
  if (!existsSync(path)) return [];
  try {
    const out = await runGit(path, ["remote", "-v"], { allowFailure: true, discover: true, timeoutMs: PROJECT_MATCH_TIMEOUT_MS });
    if (out.status !== 0) return [];
    return [...new Set(out.text.split(/\r?\n/).map((l) => l.split(/\s+/)[1] ?? "").filter(Boolean))];
  } catch {
    return [];
  }
}

export type ProjectMatches = { repo: string | null; matches: string[]; guess: string | null };

/**
 * The candidate folders (in the client's order — most recent first, at most 30) whose remote is the task's repository
 * (`owner/repo`, any case; a remote on the link's host first). `guess`: the first match, else a folder whose remote or
 * own name is the repository's name (a fork, a clone without a remote), else null. Read-only: `git remote -v` only.
 */
export async function matchProjects(text: string, paths: readonly string[]): Promise<ProjectMatches> {
  const target = taskRepo(text);
  if (!target) return { repo: null, matches: [], guess: null };
  const candidates = [...new Set(paths.filter((p) => typeof p === "string" && isAbsolute(p)))].slice(0, PROJECT_MATCH_MAX_PATHS);
  const remotes = await Promise.all(candidates.map(async (path) => ({ path, remotes: (await remoteURLs(path)).map(parseRemoteURL).filter((r) => r !== null) })));
  const lc = (s: string) => s.toLowerCase();
  const sameRepo = (r: { owner: string; repo: string }) => lc(r.owner) === lc(target.owner) && lc(r.repo) === lc(target.repo);
  const onHost = (r: { host: string }) => target.host === null || lc(r.host).replace(/^www\./, "") === target.host;
  const exact = remotes.filter((c) => c.remotes.some(sameRepo));
  const matches = [...exact.filter((c) => c.remotes.some((r) => sameRepo(r) && onHost(r))), ...exact.filter((c) => !c.remotes.some((r) => sameRepo(r) && onHost(r)))].map((c) => c.path);
  const named = remotes.find((c) => c.remotes.some((r) => lc(r.repo) === lc(target.repo)) || lc(basename(c.path)) === lc(target.repo));
  return { repo: `${target.owner}/${target.repo}`, matches, guess: matches[0] ?? named?.path ?? null };
}
