import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CUSTOM_LANGUAGE_IDS, MAKEFILE_TARGET, mappedLanguageIds, monacoLanguageFor } from "./languageMap";

const monacoDir = fileURLToPath(new URL("../../../../node_modules/monaco-editor/esm/vs/languages/definitions/", import.meta.url));
const spec = JSON.parse(readFileSync(fileURLToPath(new URL("../../../../docs/syntax-language-spec.json", import.meta.url)), "utf8")) as {
  path: string;
  monaco: string | null;
}[];

/** The ids Monaco's basic-languages register (the register.js of each definition that monaco.contribution.js imports). */
function bundledIds(): Set<string> {
  const contribution = readFileSync(fileURLToPath(new URL("../../../../node_modules/monaco-editor/esm/vs/basic-languages/monaco.contribution.js", import.meta.url)), "utf8");
  const imported = [...contribution.matchAll(/definitions\/([\w-]+)\/register\.js/g)].map((m) => m[1]);
  expect(imported.length).toBeGreaterThan(50);
  const ids = new Set<string>();
  for (const dir of readdirSync(monacoDir)) {
    if (!imported.includes(dir)) continue;
    const src = readFileSync(`${monacoDir}${dir}/register.js`, "utf8");
    for (const m of src.matchAll(/\bid:\s*"([^"]+)"/g)) ids.add(m[1]);
  }
  return ids;
}

describe("languageMap", () => {
  it("gives every path of the shared spec its Monaco language", () => {
    expect(spec.length).toBeGreaterThan(50);
    for (const c of spec) expect([c.path, monacoLanguageFor(c.path)]).toEqual([c.path, c.monaco]);
  });

  it("maps only to languages that are bundled or defined in monacoLanguages.ts", () => {
    const known = new Set<string>([...bundledIds(), ...CUSTOM_LANGUAGE_IDS]);
    const missing = [...mappedLanguageIds(), ...spec.flatMap((c) => (c.monaco ? [c.monaco] : []))].filter((id) => !known.has(id));
    expect(missing).toEqual([]);
  });

  it("matches Windows paths and names case-insensitively", () => {
    expect(monacoLanguageFor("C:\\repo\\Src\\APP.TS")).toBe("typescript");
    expect(monacoLanguageFor("C:\\repo\\DOCKERFILE")).toBe("dockerfile");
  });

  it("keeps the makefile target pattern linear on a long run of spaces", () => {
    expect(MAKEFILE_TARGET.test("all build/x.o: dep")).toBe(true);
    expect(MAKEFILE_TARGET.test("X := 1")).toBe(false);
    const began = performance.now();
    expect(MAKEFILE_TARGET.test(`x${" ".repeat(20_000)}`)).toBe(false);
    expect(MAKEFILE_TARGET.test(`x${" ".repeat(20_000)}y`)).toBe(false);
    expect(performance.now() - began).toBeLessThan(500);
  });

  it("lets a file's real extension win over a name prefix", () => {
    expect(monacoLanguageFor("a/.env.d.ts")).toBe("typescript");
    expect(monacoLanguageFor("a/.env.local")).toBe("ini");
  });
});
