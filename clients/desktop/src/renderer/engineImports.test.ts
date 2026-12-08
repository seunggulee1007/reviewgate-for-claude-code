/**
 * The renderer and the shared modules take only types from "@reviewgate/engine". Its index pulls in the whole engine
 * (git, the Agent SDK, node:*), which Vite cannot bundle for the browser: a value import there passes tsc and vitest
 * but breaks `npm run build` (0.6.0 CI). A value the renderer needs comes from a type-only engine file such as
 * engine/src/protocol.ts.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The import statements naming "@reviewgate/engine" that bring in a value (not `import type`, not all-`type` names). */
function valueImports(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^(?:import|export)\s+([^;]*?)\s+from\s+["']@reviewgate\/engine["']/gms)) {
    const clause = m[1].trim();
    if (/^type\b/.test(clause)) continue;
    const names = /\{([^}]*)\}/.exec(clause);
    if (names && !/^[\w$]+\s*,/.test(clause) && names[1].split(",").map((n) => n.trim()).filter(Boolean).every((n) => n.startsWith("type "))) continue;
    out.push(m[0].replace(/\s+/g, " "));
  }
  return out;
}

describe("the renderer bundle", () => {
  it("imports only types from the engine's index", () => {
    const found = [...sources(join(SRC, "renderer")), ...sources(join(SRC, "shared"))].flatMap((file) =>
      valueImports(readFileSync(file, "utf8")).map((line) => `${relative(SRC, file)}: ${line}`),
    );
    expect(found).toEqual([]);
  });

  it("tells a value import from a type import", () => {
    expect(valueImports('import { GUIDE_LANGUAGES } from "@reviewgate/engine";')).toHaveLength(1);
    expect(valueImports('import { A, type B } from "@reviewgate/engine";')).toHaveLength(1);
    expect(valueImports('import type { A } from "@reviewgate/engine";')).toEqual([]);
    expect(valueImports('import { type A, type B } from "@reviewgate/engine";')).toEqual([]);
    expect(valueImports('export type { A } from "@reviewgate/engine";')).toEqual([]);
  });
});
