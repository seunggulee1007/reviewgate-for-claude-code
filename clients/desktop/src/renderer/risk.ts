/**
 * Review triage: risk badges for a changed file (sensitive / deleted / large / Bash-changed / outside the app /
 * config / test) and the "risky first" ordering of the Changes list. Heuristics for where to look first, not verdicts.
 * "Bash" and "outside the app" come from the engine's `origin` (docs/PROTOCOL.md §31), never from an empty `tools`.
 */
import type { ChangedFileState } from "@reviewgate/engine";
import { create } from "zustand";
import { t } from "./i18n";
import { originOf } from "./reviewGate";
import { isSensitivePath } from "./sensitive";

export type RiskKind =
  | "sensitive" | "deleted" | "bash" | "external" | "large" | "config" | "test"
  // MARK: wave4b w4b-files — §40.2: the engine's new kinds (comp-12)
  | "permission" | "schema" | "sql" | "settings" | "ci";

/** A change of at least this many added + deleted lines is flagged "large". */
export const LARGE_CHANGE_LINES = 300;

const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|Podfile\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|go\.sum|Package\.resolved|gradle\.lockfile)$/;
const CONFIG =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|jsconfig\.json|[^/]+\.config\.(js|cjs|mjs|ts|cts|mts|json)|\.eslintrc[^/]*|\.prettierrc[^/]*|\.babelrc[^/]*|\.npmrc|\.nvmrc|\.editorconfig|\.gitignore|\.gitattributes|\.dockerignore|Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|Makefile|CMakeLists\.txt|Package\.swift|project\.pbxproj|[^/]+\.xcconfig|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|pom\.xml|Cargo\.toml|go\.mod|pyproject\.toml|setup\.(py|cfg)|requirements[^/]*\.txt|Gemfile|Podfile|[^/]+\.ya?ml|[^/]+\.toml|[^/]+\.ini|[^/]+\.plist|[^/]+\.entitlements)$/;
const TEST = /(^|\/)(__tests__|__mocks__|tests?|spec|specs|e2e|[^/]*Tests)\/|[._-](test|spec)\.[A-Za-z0-9]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|Tests?\.(swift|kt|java|cs)$/;

/** Ordered most → least alarming; the first ones carry more weight in the sort. */
const WEIGHT: Record<RiskKind, number> = { sensitive: 100, deleted: 50, bash: 30, large: 25, external: 20, config: 15, test: 0, permission: 40, schema: 35, sql: 25, settings: 20, ci: 20 };

/** The fields the badges look at — a live `ChangedFileState` or a `turn_summary` file mapped onto them. */
export type RiskInput = Pick<ChangedFileState, "path" | "status" | "tools" | "added" | "deleted"> & {
  origin?: string | null;
  // MARK: wave4b w4b-files — §40.2: what the engine decided (absent from an older engine: the rules below decide).
  risks?: readonly string[];
  riskScore?: number;
};

export function riskKinds(f: RiskInput): RiskKind[] {
  // MARK: wave4b w4b-files — §40.2: the engine's badges when it sent them (unknown kinds of a newer engine dropped).
  if (Array.isArray(f.risks)) return f.risks.filter((k): k is RiskKind => (ALL_RISKS as readonly string[]).includes(k));
  const out: RiskKind[] = [];
  const origin = originOf(f);
  if (isSensitivePath(f.path)) out.push("sensitive");
  if (f.status === "D") out.push("deleted");
  if (origin === "bash" || origin === "skill") out.push("bash"); // MARK: r2-skills-side (§31.1, M35): as the engine's
  if (origin === "external") out.push("external");
  if (f.added + f.deleted >= LARGE_CHANGE_LINES) out.push("large");
  if (LOCKFILE.test(f.path) || CONFIG.test(f.path)) out.push("config");
  if (TEST.test(f.path)) out.push("test");
  return out;
}

export function riskScore(f: ChangedFileState): number {
  if (typeof f.riskScore === "number" && Number.isFinite(f.riskScore)) return f.riskScore; // MARK: wave4b w4b-files — §40.2
  return riskKinds(f).reduce((n, k) => n + WEIGHT[k], 0);
}

// ---------------------------------------------------------------- §76 used code first

const USES_FIRST_KEY = "rg.changes.usesFirst";

/** §76: the Changes list puts the code other files use before them (localStorage `rg.changes.usesFirst`); wins over risky first. */
export const useUsesFirst = create<{ on: boolean; set(on: boolean): void }>((set) => ({
  on: (() => {
    try {
      return localStorage.getItem(USES_FIRST_KEY) === "true";
    } catch {
      return false;
    }
  })(),
  set: (on) => {
    try {
      localStorage.setItem(USES_FIRST_KEY, String(on));
    } catch {
      // the choice lasts for this window only
    }
    set({ on });
  },
}));

/**
 * §76 "쓰이는 코드 먼저": each file after the review files it uses (`uses`), the incoming order otherwise — a file's uses go
 * right before it (depth first, a cycle broken where it closes). The same rule as Core `FileUses.ordered`.
 */
export function usesFirst<F extends Pick<ChangedFileState, "path" | "uses">>(files: readonly F[]): F[] {
  const byPath = new Map<string, F>();
  for (const f of files) if (!byPath.has(f.path)) byPath.set(f.path, f);
  const seen = new Set<string>();
  const out: F[] = [];
  const visit = (f: F): void => {
    if (seen.has(f.path)) return;
    seen.add(f.path);
    for (const u of Array.isArray(f.uses) ? f.uses : []) {
      const used = typeof u?.path === "string" ? byPath.get(u.path) : undefined;
      if (used) visit(used);
    }
    out.push(f);
  };
  files.forEach(visit);
  return out;
}

/** §76: the review files whose added lines use `path`'s changed code, in `files`' order. */
export function usersOf<F extends Pick<ChangedFileState, "path" | "uses">>(path: string, files: readonly F[]): F[] {
  return files.filter((f) => Array.isArray(f.uses) && f.uses.some((u) => u?.path === path));
}

/** §76: a diff header chip — "OrderService.java · findPending, findAll". */
export function fileUseChip(path: string, names: readonly string[]): string {
  const name = path.slice(path.lastIndexOf("/") + 1) || path;
  return names.length === 0 ? name : `${name} · ${names.join(", ")}`;
}

/**
 * The Changes list's order inside a group: §79.7 the guide's suggested order when `suggested` is given (listOrder.ts
 * `suggestedNow`), else used code first (§76), else riskiest first, else git order — and in every one §81.2's
 * mechanical-only files last.
 */
export function sortForList(files: ChangedFileState[], riskFirst: boolean, uses: boolean = useUsesFirst.getState().on, suggested: readonly string[] | null = null): ChangedFileState[] {
  return mechanicalLast(suggested ? suggestedFirst(files, suggested) : uses ? usesFirst(files) : riskFirst ? sortByRisk(files) : files);
}

/** §79.7 "추천 순서": the files `order` lists, in its order (a path listed twice counts once), then the others riskiest first. */
export function suggestedFirst(files: ChangedFileState[], order: readonly string[]): ChangedFileState[] {
  const rank = new Map<string, number>();
  order.forEach((p, i) => {
    if (!rank.has(p)) rank.set(p, i);
  });
  const listed = files.filter((f) => rank.has(f.path)).sort((a, b) => rank.get(a.path)! - rank.get(b.path)!);
  return [...listed, ...sortByRisk(files.filter((f) => !rank.has(f.path)))];
}

/** §81.2: every change of the file is mechanical — generated, whitespace or imports only (a class of a newer engine too). */
export function isMechanicalFile(f: { mechanical?: unknown }): boolean {
  return typeof f.mechanical === "string" && f.mechanical.length > 0;
}

/**
 * §81.2: the list row's tag of a mechanical-only file — "import만" / "공백만" / "생성됨" (en "Imports only", "Whitespace only",
 * "Generated"); null for none or a class this client does not name. The keys carry "(list tag)" as toolTag's do: "Whitespace
 * only" alone is §41.2's rule name ("공백만 바뀜").
 */
export function mechanicalTag(f: { mechanical?: unknown }): { text: string; help: string } | null {
  const tag = (english: string): string => {
    const key = `${english} (list tag)`;
    const s = t(key);
    return s === key ? english : s;
  };
  switch (f.mechanical) {
    case "import":
      return { text: tag("Imports only"), help: t("Only import lines changed — it comes last in the list") };
    case "whitespace":
      return { text: tag("Whitespace only"), help: t("Only whitespace changed — it comes last in the list") };
    case "generated":
      return { text: tag("Generated"), help: t("A generated file — it comes last in the list") };
    default:
      return null;
  }
}

/** §81.2: mechanical-only files after the others, both parts in the order they came (stable). */
export function mechanicalLast<F extends { mechanical?: unknown }>(files: F[]): F[] {
  if (!files.some(isMechanicalFile)) return files;
  return [...files.filter((f) => !isMechanicalFile(f)), ...files.filter(isMechanicalFile)];
}

/** Riskiest first; ties keep git order (Array.prototype.sort is stable). */
export function sortByRisk(files: ChangedFileState[]): ChangedFileState[] {
  return files
    .map((f, i) => ({ f, i, score: riskScore(f) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.f);
}

export function riskLabel(k: RiskKind): string {
  switch (k) {
    case "sensitive":
      return t("Sensitive");
    case "deleted":
      return t("Deleted");
    case "bash":
      return t("Changed by Bash");
    case "external":
      return t("Outside change");
    case "large":
      return t("Large");
    case "config":
      return t("Config");
    case "test":
      return t("Test");
    // MARK: wave4b w4b-files — §40.2
    case "permission":
      return t("Permission");
    case "schema":
      return t("Schema");
    case "sql":
      return t("SQL");
    case "settings":
      return t("Settings file");
    case "ci":
      return t("CI");
  }
}

export function riskHelp(k: RiskKind): string {
  switch (k) {
    case "sensitive":
      return t("Claude settings, hooks, MCP config, CLAUDE.md, CI workflows or env files — check carefully before accepting");
    case "deleted":
      return t("The file was deleted");
    case "bash":
      return t("Changed by a shell command rather than an edit tool — the change was not shown to you as an edit");
    case "external":
      return t("Not changed by a Claude tool — it may be the IDE, another session or a git pull");
    case "large":
      return t("{0}+ lines changed", LARGE_CHANGE_LINES);
    case "config":
      return t("Build / dependency configuration or a lockfile");
    case "test":
      return t("Test file");
    // MARK: wave4b w4b-files — §40.2
    case "permission":
      return t("The file's permission changed — e.g. made executable (644 → 755)");
    case "schema":
      return t("Database schema or migration (*.sql, db/migration, Flyway, Liquibase)");
    case "sql":
      return t("MyBatis mapper — the SQL the app runs");
    case "settings":
      return t("Settings or credentials (application*.yml, *.properties) — may hold connection details or secrets");
    case "ci":
      return t("Build pipeline (Jenkinsfile, GitHub workflows, …) — runs on the build server");
  }
}

/** pill colour class per badge (styles.css `.pill.*`). */
export function riskTone(k: RiskKind): string {
  switch (k) {
    case "sensitive":
    case "deleted":
      return "red";
    case "bash":
    case "large":
      return "orange";
    case "external":
      return "gray external";
    case "config":
      return "gray";
    case "test":
      return "green";
    // MARK: wave4b w4b-files — §40.2
    case "permission":
    case "schema":
      return "orange";
    case "sql":
    case "settings":
    case "ci":
      return "gray";
  }
}

// MARK: wave4b w4b-files — §40.2: the engine's order (FILE_RISK_KINDS), also the legend's.
export const ALL_RISKS: RiskKind[] = ["sensitive", "deleted", "permission", "schema", "bash", "sql", "large", "settings", "ci", "external", "config", "test"];
