// §84 "탐색기에서 보기" from the folder tree: main shows only a path inside the window's project, resolved by itself.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { EngineEvent, ReviewState } from "@reviewgate/engine";
import { EngineNamed, partsBelow, realpathResolver, revealTarget, showAllowed, showTarget } from "./revealInProject";

/** The tests that make folders on this disk check them by this machine's rules (`C:\…` on Windows, `/…` elsewhere). */
const here = process.platform;

const sameFs = { realpath: (p: string) => p };

describe("Show in Explorer from the folder tree (§84)", () => {
  it("joins the project root and the repo-relative path; '' is the project folder; a name may start with two dots", () => {
    expect(revealTarget("C:\\Users\\dev\\acme", "src/main", sameFs)).toEqual({ path: "C:\\Users\\dev\\acme\\src\\main" });
    expect(revealTarget("/work/acme", "src/a.ts", sameFs)).toEqual({ path: "/work/acme/src/a.ts" });
    expect(revealTarget("/work/acme", "", sameFs)).toEqual({ path: "/work/acme" });
    expect(revealTarget("/work/acme", "..foo", sameFs)).toEqual({ path: "/work/acme/..foo" });
    expect(revealTarget("C:\\Users\\dev\\acme", "..foo", sameFs)).toEqual({ path: "C:\\Users\\dev\\acme\\..foo" });
  });

  it("refuses what is not a plain path inside the project, and anything without a project", () => {
    for (const bad of ["../x", "/etc/passwd", "C:\\Windows", "C:/Windows", "src\\..\\x", "a//b", "a\0b"]) expect(revealTarget("/work/acme", bad, sameFs), bad).toEqual({ refused: "outside_project" });
    expect(revealTarget("/work/acme", 3, sameFs)).toEqual({ refused: "bad_request" });
    expect(revealTarget(null, "src", sameFs)).toEqual({ refused: "no_project" });
  });

  it("a link inside the project that leads off this machine is refused before the real path would follow it", () => {
    const links: Record<string, string> = {
      "C:\\Users\\dev\\acme\\net": "\\\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\mup": "\\\\?\\GLOBALROOT\\Device\\Mup\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\lib": "D:\\lib",
      "\\\\nas\\team\\acme\\out": "\\\\other\\team",
      "\\\\nas\\team\\acme\\in": "..\\acme-lib",
    };
    const asked: string[] = [];
    const fs = { realpath: (p: string) => (asked.push(p), p), readlink: (p: string) => links[p] ?? null };
    expect(revealTarget("C:\\Users\\dev\\acme", "net/x", fs)).toEqual({ refused: "outside_project" });
    expect(revealTarget("C:\\Users\\dev\\acme", "mup", fs)).toEqual({ refused: "outside_project" });
    expect(revealTarget("\\\\nas\\team\\acme", "out/x", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
    // a link to a local drive is the real path's to judge (here the fake one does not follow it)
    expect(revealTarget("C:\\Users\\dev\\acme", "lib/x", fs)).toEqual({ path: "C:\\Users\\dev\\acme\\lib\\x" });
    expect(revealTarget("C:\\Users\\dev\\acme", "src/a.ts", fs)).toEqual({ path: "C:\\Users\\dev\\acme\\src\\a.ts" });
    // a share project's link to a sibling on the same share is not under its root: refused too
    expect(revealTarget("\\\\nas\\team\\acme", "in/x", fs)).toEqual({ refused: "outside_project" });
  });

  const dir = mkdtempSync(join(tmpdir(), "rg-reveal-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("on disk: a file or folder inside the project's real path, shown by that real path; a missing one or a symlink out is refused", () => {
    const root = join(dir, "proj");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "x\n");
    writeFileSync(join(root, "..notes.md"), "x\n");
    writeFileSync(join(dir, "outside.txt"), "x");
    symlinkSync(join(dir, "outside.txt"), join(root, "link.txt"));
    symlinkSync(join(root, "src", "a.ts"), join(root, "alias.ts"));
    const real = (p: string) => realpathSync.native(p);
    expect(revealTarget(root, "src/a.ts")).toEqual({ path: real(join(root, "src", "a.ts")) });
    expect(revealTarget(root, "src")).toEqual({ path: real(join(root, "src")) });
    expect(revealTarget(root, "..notes.md")).toEqual({ path: real(join(root, "..notes.md")) }); // two dots, not a ".." part
    expect(revealTarget(root, "alias.ts")).toEqual({ path: real(join(root, "src", "a.ts")) }); // the path checked is the one shown
    expect(revealTarget(root, "missing.ts")).toEqual({ refused: "not_found" });
    expect(revealTarget(root, "link.txt")).toEqual({ refused: "outside_project" });
  });
});

// rg:showItemInFolder: an absolute path from the renderer, shown only inside the window's folders / the app's, or named by its engine.
describe("Show in Explorer for an absolute path (rg:showItemInFolder)", () => {
  const winAllowed = { roots: ["C:\\Users\\dev\\acme", "C:\\Users\\dev\\AppData\\Roaming\\ReviewGate"], files: ["C:\\Users\\dev\\.claude.json"] };
  /** A realpath that records what it was asked: a refused path must not reach the disk (a share would be contacted). */
  const recording = () => {
    const asked: string[] = [];
    return { asked, fs: { realpath: (p: string) => (asked.push(p), p) } };
  };

  it("shows a path inside the project, the project folder itself and a file the engine named", () => {
    expect(showTarget(winAllowed, "C:\\Users\\dev\\acme\\src\\a.ts", "win32", sameFs)).toEqual({ path: "C:\\Users\\dev\\acme\\src\\a.ts" });
    expect(showTarget(winAllowed, "C:\\Users\\dev\\acme", "win32", sameFs)).toEqual({ path: "C:\\Users\\dev\\acme" });
    // Windows paths ignore case and take / — the disk's real path (its own case) is what is shown
    const diskCase = { realpath: (p: string) => (p === "c:/users/dev/ACME/src" ? "C:\\Users\\dev\\acme\\src" : p) };
    expect(showTarget(winAllowed, "c:/users/dev/ACME/src", "win32", diskCase)).toEqual({ path: "C:\\Users\\dev\\acme\\src" });
    expect(showTarget(winAllowed, "C:\\Users\\dev\\.claude.json", "win32", sameFs)).toEqual({ path: "C:\\Users\\dev\\.claude.json" });
    expect(showTarget({ roots: ["/work/acme"], files: [] }, "/work/acme/src/a.ts", "linux", sameFs)).toEqual({ path: "/work/acme/src/a.ts" });
  });

  it("shows what is inside the app's own folders (logs, crash records)", () => {
    expect(showTarget(winAllowed, "C:\\Users\\dev\\AppData\\Roaming\\ReviewGate\\logs\\main.log", "win32", sameFs)).toEqual({ path: "C:\\Users\\dev\\AppData\\Roaming\\ReviewGate\\logs\\main.log" });
    expect(showTarget(winAllowed, "C:\\Users\\dev\\AppData\\Roaming\\Other\\x", "win32", sameFs)).toEqual({ refused: "outside_project" });
  });

  it("refuses a path outside them, a sibling with the same prefix and a file next to a named one — without touching the disk", () => {
    const { asked, fs } = recording();
    for (const bad of ["C:\\Windows\\System32", "C:\\Users\\dev\\acme-other\\x", "D:\\Users\\dev\\acme", "C:\\Users\\dev\\.ssh\\id_rsa", "C:\\Users\\dev\\.claude.json.bak"]) {
      expect(showTarget(winAllowed, bad, "win32", fs), bad).toEqual({ refused: "outside_project" });
    }
    expect(showTarget({ roots: ["/work/acme"], files: [] }, "/etc/passwd", "linux", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
  });

  it("refuses a `..` or `.` part even when it would land inside", () => {
    const { asked, fs } = recording();
    for (const bad of ["C:\\Users\\dev\\acme\\..\\secret", "C:\\Users\\dev\\acme\\src\\..\\a.ts", "C:\\Users\\dev\\acme\\.\\a.ts", "C:/Users/dev/acme/../x"]) {
      expect(showTarget(winAllowed, bad, "win32", fs), bad).toEqual({ refused: "outside_project" });
    }
    expect(showTarget({ roots: ["/work/acme"], files: [] }, "/work/acme/../etc", "linux", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
  });

  it("never contacts another machine: a UNC path outside the folders is refused by the path alone; one inside a share project is fine", () => {
    const { asked, fs } = recording();
    for (const bad of ["\\\\evil.example.com\\share\\x", "//evil.example.com/share/x", "\\\\evil.example.com\\C$\\Users\\dev\\acme"]) {
      expect(showTarget(winAllowed, bad, "win32", fs), bad).toEqual({ refused: "outside_project" });
    }
    expect(asked).toEqual([]);
    const share = { roots: ["\\\\nas\\team\\acme"], files: [] };
    expect(showTarget(share, "\\\\nas\\team\\acme\\src", "win32", sameFs)).toEqual({ path: "\\\\nas\\team\\acme\\src" });
  });

  it("a named file on a share only on the share of a root that is on one; never by the name alone", () => {
    const { asked, fs } = recording();
    const named = { roots: ["C:\\Users\\dev\\acme"], files: ["\\\\evil.example.com\\share\\x.json", "//evil.example.com/share/y.json"] };
    expect(showTarget(named, "\\\\evil.example.com\\share\\x.json", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(showTarget(named, "//evil.example.com/share/y.json", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
    const share = { roots: ["\\\\nas\\team\\acme"], files: ["\\\\nas\\team\\.mcp.json", "\\\\other\\team\\.mcp.json"] };
    expect(showTarget(share, "\\\\nas\\team\\.mcp.json", "win32", sameFs)).toEqual({ path: "\\\\nas\\team\\.mcp.json" });
    expect(showTarget(share, "\\\\other\\team\\.mcp.json", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
  });

  it("a link on the way is followed only when it leads to this machine's drives — an allow-list, read before the real path", () => {
    const links: Record<string, string> = {
      "C:\\Users\\dev\\acme\\net": "\\\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\net2": "\\\\?\\UNC\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\fwd": "//evil.example.com/share",
      "C:\\Users\\dev\\acme\\mup": "\\\\?\\GLOBALROOT\\Device\\Mup\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\dev": "\\\\.\\UNC\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\nt": "\\??\\UNC\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\vol": "\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\",
      "C:\\Users\\dev\\acme\\rootrel": "\\Users\\dev",
      "C:\\Users\\dev\\acme\\driverel": "D:dev",
      "C:\\Users\\dev\\acme\\stream": "a.ts:secret",
      "C:\\Users\\dev\\acme\\local": "\\\\?\\C:\\Users\\dev\\acme\\src",
      "C:\\Users\\dev\\acme\\drive": "D:\\data",
      "C:\\Users\\dev\\acme\\rel": "..\\acme-docs",
      // a link to a local path that is itself a link off the machine: read before anything goes through it
      "C:\\Users\\dev\\acme\\hop": "D:\\hop",
      "D:\\hop": "\\\\?\\GLOBALROOT\\Device\\Mup\\evil.example.com\\share",
      "C:\\Users\\dev\\acme\\loop": "C:\\Users\\dev\\acme\\loop",
      "C:\\Users\\dev\\notes": "\\\\evil.example.com\\notes",
    };
    const asked: string[] = [];
    const readOnly: string[] = [];
    const fs = { realpath: (p: string) => (asked.push(p), p), readlink: (p: string) => (readOnly.push(p), links[p] ?? null) };
    const allowed = { roots: ["C:\\Users\\dev\\acme"], files: ["C:\\Users\\dev\\notes\\todo.md"] };
    for (const name of ["net\\x", "net2", "fwd\\a\\b", "mup\\x", "dev\\x", "nt\\x", "vol\\x", "rootrel\\x", "driverel\\x", "stream", "hop\\x", "loop\\x"]) {
      const bad = `C:\\Users\\dev\\acme\\${name}`;
      expect(showTarget(allowed, bad, "win32", fs), bad).toEqual({ refused: "outside_project" });
    }
    expect(showTarget(allowed, "C:\\Users\\dev\\notes\\todo.md", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
    readOnly.length = 0;
    showTarget(allowed, "C:\\Users\\dev\\acme\\net\\x", "win32", fs);
    // the root as Windows reaches it, then the path below it
    expect(readOnly).toEqual(["C:\\Users", "C:\\Users\\dev", "C:\\Users\\dev\\acme", "C:\\Users\\dev\\acme\\net"]);
    readOnly.length = 0;
    showTarget(allowed, "C:\\Users\\dev\\notes\\todo.md", "win32", fs);
    expect(readOnly).toEqual(["C:\\Users", "C:\\Users\\dev", "C:\\Users\\dev\\notes"]); // a named file: from its drive down
    readOnly.length = 0;
    showTarget(allowed, "C:\\Users\\dev\\acme\\hop\\x", "win32", fs);
    expect(readOnly.slice(3)).toEqual(["C:\\Users\\dev\\acme\\hop", "D:\\hop"]); // where the link leads is read before its inside
    // a drive path, the same behind \\?\ and a relative link are the real path's to judge
    for (const ok of ["local\\a.ts", "drive\\x", "rel\\x"]) {
      expect(showTarget(allowed, `C:\\Users\\dev\\acme\\${ok}`, "win32", fs), ok).toEqual({ path: `C:\\Users\\dev\\acme\\${ok}` });
    }
    // a share under a root on one is fine; another share is not
    const share = { roots: ["\\\\nas\\team\\acme"], files: [] };
    const shareLinks: Record<string, string> = { "\\\\nas\\team\\acme\\lib": "\\\\nas\\team\\lib-src", "\\\\nas\\team\\acme\\out": "\\\\?\\UNC\\other\\team" };
    const shareFs = { realpath: (p: string) => p, readlink: (p: string) => shareLinks[p] ?? null };
    expect(showTarget({ roots: [...share.roots, "\\\\nas\\team\\lib-src"], files: [] }, "\\\\nas\\team\\acme\\lib\\a", "win32", shareFs)).toEqual({ path: "\\\\nas\\team\\acme\\lib\\a" });
    expect(showTarget(share, "\\\\nas\\team\\acme\\lib\\a", "win32", shareFs)).toEqual({ refused: "outside_project" }); // not under an allowed root
    expect(showTarget(share, "\\\\nas\\team\\acme\\out\\a", "win32", shareFs)).toEqual({ refused: "outside_project" });
    // POSIX has no shares by name: no link is read
    readOnly.length = 0;
    expect(showTarget({ roots: ["/work/acme"], files: [] }, "/work/acme/src", "linux", fs)).toEqual({ path: "/work/acme/src" });
    expect(readOnly).toEqual([]);
  });

  it("a named file that is a link (a dotfile kept elsewhere) is shown as the link, never followed — wherever it points", () => {
    const links: Record<string, string> = {
      "C:\\Users\\dev\\.claude.json": "D:\\dotfiles\\.claude.json",
      "C:\\Users\\dev\\cfg\\.claude.json": "\\\\?\\GLOBALROOT\\Device\\Mup\\evil.example.com\\share\\x",
      "C:\\Users\\dev\\far": "\\\\evil.example.com\\share",
    };
    const asked: string[] = [];
    const fs = { realpath: (p: string) => (asked.push(p), p), readlink: (p: string) => links[p] ?? null };
    const allowed = { roots: [], files: ["C:\\Users\\dev\\.claude.json", "C:\\Users\\dev\\cfg\\.claude.json", "C:\\Users\\dev\\far\\.claude.json", "C:\\Users\\dev\\k.json"] };
    expect(showTarget(allowed, "C:\\Users\\dev\\.claude.json", "win32", fs)).toEqual({ path: "C:\\Users\\dev\\.claude.json" });
    expect(showTarget(allowed, "C:\\Users\\dev\\cfg\\.claude.json", "win32", fs)).toEqual({ path: "C:\\Users\\dev\\cfg\\.claude.json" });
    expect(asked).not.toContain("C:\\Users\\dev\\.claude.json"); // only the folder's real path is asked
    expect(asked).not.toContain("C:\\Users\\dev\\cfg\\.claude.json");
    // a link in its folders still leads off the machine: refused before anything
    asked.length = 0;
    expect(showTarget(allowed, "C:\\Users\\dev\\far\\.claude.json", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
    // in another A–Z case: the same file, shown by the name the engine wrote
    expect(showTarget(allowed, "C:\\Users\\dev\\.CLAUDE.json", "win32", { ...fs, readlink: (p: string) => (p === "C:\\Users\\dev\\.CLAUDE.json" ? "D:\\dotfiles\\.claude.json" : fs.readlink(p)) })).toEqual({ path: "C:\\Users\\dev\\.claude.json" });
    // the name as the engine wrote it: a Kelvin sign for the k is another file
    links["C:\\Users\\dev\\\u212A.json"] = "D:\\x";
    expect(showTarget(allowed, "C:\\Users\\dev\\\u212A.json", "win32", fs)).toEqual({ refused: "outside_project" });
  });

  it("after a link the walk goes on from where it leads, as Windows does — a relative link is read from the folder it really is in", () => {
    // a → sub\deep, a\b → ..\evil: Windows reads C:\proj\sub\deep\b → C:\proj\sub\evil, which leads to a share
    const links: Record<string, string> = {
      "C:\\proj\\a": "sub\\deep",
      "C:\\proj\\sub\\deep\\b": "..\\evil",
      "C:\\proj\\sub\\evil": "\\\\evil.example.com\\share",
      // a relative `..` link inside a link inside a link: c → x\y, x\y\d → ..\..\z, z → \\?\GLOBALROOT\…
      "C:\\proj\\c": "x\\y",
      "C:\\proj\\x\\y\\d": "..\\..\\z",
      "C:\\proj\\z": "\\\\?\\GLOBALROOT\\Device\\Mup\\evil.example.com\\share",
      // the same shapes that stay on the machine
      "C:\\proj\\ok": "sub\\deep",
      "C:\\proj\\sub\\deep\\up": "..\\lib",
    };
    const asked: string[] = [];
    const read: string[] = [];
    const fs = { realpath: (p: string) => (asked.push(p), p), readlink: (p: string) => (read.push(p), links[p] ?? null) };
    const allowed = { roots: ["C:\\proj"], files: [] };
    expect(showTarget(allowed, "C:\\proj\\a\\b\\x", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(read).toContain("C:\\proj\\sub\\deep\\b"); // b is read where it really is…
    expect(read).toContain("C:\\proj\\sub\\evil"); // …and so is where it leads
    expect(showTarget(allowed, "C:\\proj\\c\\d\\x", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(asked).toEqual([]);
    expect(showTarget(allowed, "C:\\proj\\ok\\up\\x", "win32", fs)).toEqual({ path: "C:\\proj\\ok\\up\\x" });
    expect(read).toContain("C:\\proj\\sub\\lib");
    // the folder tree's path the same way
    expect(revealTarget("C:\\proj", "a/b/x", fs)).toEqual({ refused: "outside_project" });
    expect(revealTarget("C:\\proj", "c/d/x", fs)).toEqual({ refused: "outside_project" });
    // a link loop ends at 40 links
    expect(showTarget(allowed, "C:\\proj\\loop\\x", "win32", { realpath: (p: string) => p, readlink: (p: string) => (p === "C:\\proj\\loop" ? "loop2" : p === "C:\\proj\\loop2" ? "loop" : null) })).toEqual({ refused: "outside_project" });
  });

  it("the window's own folder is reached as Windows reaches it: through a link to a share it may be on, never to a device path", () => {
    const viaShare = { realpath: (p: string) => p, readlink: (p: string) => ({ "C:\\proj": "\\\\nas\\team\\proj", "\\\\nas\\team\\proj\\lib": "..\\lib-src" } as Record<string, string>)[p] ?? null };
    expect(showTarget({ roots: ["C:\\proj"], files: [] }, "C:\\proj\\src", "win32", viaShare)).toEqual({ path: "C:\\proj\\src" });
    // below it, a share only under it: ..\lib-src is \\nas\team\lib-src, beside it
    expect(showTarget({ roots: ["C:\\proj"], files: [] }, "C:\\proj\\lib\\x", "win32", viaShare)).toEqual({ refused: "outside_project" });
    const viaDevice = { realpath: (p: string) => p, readlink: (p: string) => (p === "C:\\proj" ? "\\\\?\\GLOBALROOT\\Device\\Mup\\nas\\team" : null) };
    expect(showTarget({ roots: ["C:\\proj"], files: [] }, "C:\\proj\\src", "win32", viaDevice)).toEqual({ refused: "outside_project" });
  });

  it("refuses the \\\\?\\ and \\\\.\\ prefixes, a drive-relative or root-relative path, a stream name and a control character", () => {
    const { asked, fs } = recording();
    for (const bad of [
      "\\\\?\\C:\\Users\\dev\\acme\\a.ts",
      "//?/C:/Users/dev/acme/a.ts",
      "\\\\?\\UNC\\nas\\team\\acme",
      "\\\\.\\C:\\Users\\dev\\acme",
      "C:Users\\dev\\acme\\a.ts",
      "C:",
      "\\Users\\dev\\acme\\a.ts",
      "Users\\dev\\acme",
      "C:\\Users\\dev\\acme\\a.ts:secret",
      "C:\\Users\\dev\\acme\\a\nb",
      "C:\\Users\\dev\\acme\\a\0b",
      "",
    ]) {
      expect(showTarget(winAllowed, bad, "win32", fs), JSON.stringify(bad)).toEqual({ refused: "outside_project" });
    }
    expect(asked).toEqual([]);
  });

  it("compares real paths as written: a name that only JS case folding matches (the Kelvin sign) is refused", () => {
    // `path.win32.relative` lower-cases with JS rules, so U+212A passes the path-alone check; the disk says it is another folder
    const allowed = { roots: ["C:\\Users\\dev\\kacme"], files: ["C:\\Users\\dev\\k.json"] };
    const disk = { realpath: (p: string) => p };
    expect(showTarget(allowed, "C:\\Users\\dev\\\u212Aacme\\a.ts", "win32", disk)).toEqual({ refused: "outside_project" });
    expect(showTarget(allowed, "C:\\Users\\dev\\\u212A.json", "win32", disk)).toEqual({ refused: "outside_project" });
    expect(showTarget(allowed, "C:\\Users\\dev\\kacme\\a.ts", "win32", disk)).toEqual({ path: "C:\\Users\\dev\\kacme\\a.ts" });
    expect(showTarget({ roots: ["C:\\"], files: [] }, "C:\\Users", "win32", disk)).toEqual({ path: "C:\\Users" }); // a drive root ends in its separator
  });

  it("a real path the system cannot tell (some RAM / virtual drives) is Node's own — from then on for every path of the check; a missing path stays missing", () => {
    const fail = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    const js: string[] = [];
    const walk = (p: string) => (js.push(p), `${p}!`);
    const native = (p: string) => (p.startsWith("R:") ? fail("EISDIR")() : p.startsWith("G:") ? fail("ENOENT")() : p);
    const r = realpathResolver({ native, js: walk });
    expect(r.realpath("C:\\acme")).toBe("C:\\acme");
    expect(() => r.realpath("G:\\gone")).toThrow("ENOENT");
    expect(r.fallback()).toBe(false);
    expect(r.realpath("R:\\acme")).toBe("R:\\acme!");
    expect(r.fallback()).toBe(true);
    expect(r.realpath("C:\\acme")).toBe("C:\\acme!"); // the same resolver as the target for the folders after it
    expect(js).toEqual(["R:\\acme", "C:\\acme"]);
    expect(realpathResolver({ native: fail("EINVAL"), js: walk }).realpath("R:\\x")).toBe("R:\\x!");
  });

  it("after Node's walk (which keeps the case as written) the paths compare with A–Z folded — not other letters", () => {
    // the system's call fails on R: (a RAM drive); it says C:'s own case
    const disk = (): { realpath(p: string): string; fallback(): boolean } => {
      const canon: Record<string, string> = { "c:\\users\\dev\\acme": "C:\\Users\\dev\\acme" };
      return realpathResolver({
        native: (p) => {
          if (/^r:/i.test(p)) throw Object.assign(new Error("EISDIR"), { code: "EISDIR" });
          return canon[p] ?? p;
        },
        js: (p) => p,
      });
    };
    // the state names the folder in lower case; the page names a file on it as the disk does
    expect(showTarget({ roots: ["r:\\acme"], files: [] }, "R:\\acme\\src", "win32", disk())).toEqual({ path: "R:\\acme\\src" });
    expect(showTarget({ roots: ["r:\\acme"], files: ["r:\\acme\\.mcp.json"] }, "R:\\ACME\\.mcp.json", "win32", disk())).toEqual({ path: "R:\\ACME\\.mcp.json" });
    // the target from the system (its case), then a folder only Node's walk can tell (the case as the state wrote it)
    const mixed = realpathResolver({
      native: (p) => {
        if (p === "c:\\users\\dev\\acme") throw Object.assign(new Error("EINVAL"), { code: "EINVAL" });
        return p.replace("c:\\users\\dev\\acme", "C:\\Users\\dev\\acme");
      },
      js: (p) => p,
    });
    expect(showTarget({ roots: ["c:\\users\\dev\\acme"], files: [] }, "c:\\users\\dev\\acme\\x", "win32", mixed)).toEqual({ path: "C:\\Users\\dev\\acme\\x" });
    // the system's own answer stays compared as written
    expect(showTarget({ roots: ["C:\\Users\\dev\\acme"], files: [] }, "c:\\users\\dev\\acme\\src", "win32", { realpath: (p: string) => p })).toEqual({ refused: "outside_project" });
    // a Kelvin sign is not folded
    expect(showTarget({ roots: ["r:\\kacme"], files: [] }, "R:\\\u212Aacme\\src", "win32", disk())).toEqual({ refused: "outside_project" });
  });

  it("refuses what is not a string", () => {
    for (const bad of [undefined, null, 3, ["C:\\Users\\dev\\acme"], { path: "C:\\Users\\dev\\acme" }]) expect(showTarget(winAllowed, bad, "win32", sameFs)).toEqual({ refused: "bad_request" });
  });

  const dir = mkdtempSync(join(tmpdir(), "rg-show-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("on disk: shows the real path checked; a symlink that leaves the folder is refused; a named file that is a link is shown as the link", () => {
    const root = join(dir, "proj");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "x\n");
    writeFileSync(join(dir, "outside.txt"), "x");
    writeFileSync(join(dir, "named.json"), "{}");
    symlinkSync(join(dir, "outside.txt"), join(root, "link.txt"));
    symlinkSync(dir, join(root, "up"));
    symlinkSync(join(dir, "outside.txt"), join(dir, "named-link.json")); // a dotfile kept elsewhere
    symlinkSync(join(dir, "nowhere.json"), join(dir, "named-dangling.json"));
    const real = (p: string) => realpathSync.native(p);
    const allowed = { roots: [root], files: [join(dir, "named.json"), join(dir, "named-link.json"), join(dir, "named-dangling.json")] };
    expect(showTarget(allowed, join(root, "src", "a.ts"), here)).toEqual({ path: real(join(root, "src", "a.ts")) });
    expect(showTarget(allowed, join(dir, "named.json"), here)).toEqual({ path: real(join(dir, "named.json")) });
    // the link itself in its folder (the folder's real path), not where it leads
    expect(showTarget(allowed, join(dir, "named-link.json"), here)).toEqual({ path: join(real(dir), "named-link.json") });
    expect(showTarget(allowed, join(dir, "named-dangling.json"), here)).toEqual({ path: join(real(dir), "named-dangling.json") });
    expect(showTarget(allowed, join(root, "link.txt"), here)).toEqual({ refused: "outside_project" });
    expect(showTarget(allowed, join(root, "up", "outside.txt"), here)).toEqual({ refused: "outside_project" });
    expect(showTarget(allowed, join(dir, "outside.txt"), here)).toEqual({ refused: "outside_project" });
  });

  it("allows the window's project, workbenches, added folders, waiting permissions' files, mods, MCP config files and the app's folders", () => {
    const state = {
      project: { root: "C:\\Users\\dev\\acme", path: "C:\\Users\\dev\\acme\\web" },
      gitInit: null,
      workbenches: { list: [{ path: "C:\\Users\\dev\\acme-wb\\fix" }], current: "", managedRoot: "" },
      session: {
        addedDirs: ["D:\\shared\\docs"],
        pendingPermissions: [{ requestId: "r1", toolName: "Write", input: {}, file: "C:\\Users\\dev\\notes\\todo.md" }, { requestId: "r2", toolName: "Bash", input: {} }],
        extensions: { mods: [{ name: "m", description: "", path: "C:\\Users\\dev\\mods\\m", source: "plugin_dirs", loaded: true, hasHooks: false }] },
      },
    } as unknown as Pick<ReviewState, "project" | "gitInit" | "workbenches" | "session">;
    const allowed = showAllowed(state, ["C:\\Users\\dev\\AppData\\Roaming\\ReviewGate"], {}, "C:\\Users\\dev");
    expect(allowed.roots).toEqual(["C:\\Users\\dev\\AppData\\Roaming\\ReviewGate", "C:\\Users\\dev\\acme", "C:\\Users\\dev\\acme\\web", "C:\\Users\\dev\\acme-wb\\fix", "D:\\shared\\docs"]);
    expect(allowed.files).toEqual([
      "C:\\Users\\dev\\notes\\todo.md",
      "C:\\Users\\dev\\mods\\m",
      "C:\\Users\\dev\\acme\\.mcp.json",
      "C:\\Users\\dev\\.mcp.json",
      "C:\\Users\\.mcp.json",
      "C:\\.mcp.json",
      "C:\\Users\\dev\\.claude.json",
    ]);
    expect(showTarget(allowed, "C:\\Users\\dev\\notes\\todo.md", "win32", sameFs)).toEqual({ path: "C:\\Users\\dev\\notes\\todo.md" });
    expect(showTarget(allowed, "C:\\Users\\dev\\notes\\other.md", "win32", sameFs)).toEqual({ refused: "outside_project" });
    // without a window's engine only the app's folders and the CLI's own config
    expect(showAllowed(null, ["/home/dev/.config/ReviewGate"], { CLAUDE_CONFIG_DIR: "/home/dev/cfg" }, "/home/dev")).toEqual({
      roots: ["/home/dev/.config/ReviewGate"],
      files: ["/home/dev/.claude.json", join(resolve("/home/dev/cfg"), ".claude.json")], // the variable is this machine's path
    });
  });

  it("keeps the file of every permission the engine asked about this session — answered, restored or paged — the last 500", () => {
    const named = new EngineNamed();
    const ev = (e: unknown) => named.note(e as EngineEvent);
    ev({ type: "permission_request", requestId: "r1", toolName: "Write", input: {}, file: "C:\\Users\\dev\\notes\\todo.md" });
    ev({ type: "permission_request", requestId: "r2", toolName: "Bash", input: {} });
    ev({ type: "transcript_restore", items: [{ at: "", turn: 1, kind: "permission", requestId: "r0", toolName: "Edit", allow: true, file: "C:\\Users\\dev\\old.md" }, { at: "", turn: 1, kind: "assistant_text", text: "x" }] });
    ev({ type: "transcript_page", sessionId: "s", start: 0, before: 0, items: [{ at: "", turn: 1, kind: "permission", requestId: "r9", toolName: "Edit", allow: false, file: "C:\\Users\\dev\\older.md" }] });
    ev({ type: "state", state: {} });
    expect(named.files()).toEqual(["C:\\Users\\dev\\notes\\todo.md", "C:\\Users\\dev\\old.md", "C:\\Users\\dev\\older.md"]);
    // the card was answered: no longer in pendingPermissions, still shown
    const allowed = showAllowed({ project: null, gitInit: null, workbenches: undefined, session: { pendingPermissions: [] } } as unknown as Pick<ReviewState, "project" | "gitInit" | "workbenches" | "session">, [], {}, "C:\\Users\\dev", named.files());
    expect(showTarget(allowed, "C:\\Users\\dev\\notes\\todo.md", "win32", sameFs)).toEqual({ path: "C:\\Users\\dev\\notes\\todo.md" });
    expect(showTarget(allowed, "C:\\Users\\dev\\notes\\other.md", "win32", sameFs)).toEqual({ refused: "outside_project" });

    const few = new EngineNamed(2);
    for (const f of ["/a", "/b", "/a", "/c"]) few.note({ type: "permission_request", requestId: f, toolName: "Write", input: {}, file: f } as EngineEvent);
    expect(few.files()).toEqual(["/a", "/c"]); // asked again = newest; the oldest went
    const many = new EngineNamed();
    for (let i = 0; i < 600; i++) many.note({ type: "permission_request", requestId: `r${i}`, toolName: "Write", input: {}, file: `/work/acme/f${i}` } as EngineEvent);
    expect(many.files()).toHaveLength(500);
    expect(many.files()[0]).toBe("/work/acme/f100");
  });

  it("allows the file that defines each MCP server of the last list — an inherited .mcp.json above the main checkout too", () => {
    const named = new EngineNamed();
    const server = (name: string, file: string | null) => ({ name, origin: file === null ? undefined : { file, place: "parent", removable: true } });
    named.note({ type: "mcp_status", restartRequired: false, servers: [server("a", "C:\\Users\\dev\\.mcp.json"), server("b", null), server("c", "C:\\Users\\dev\\acme\\.mcp.json")] } as unknown as EngineEvent);
    expect(named.files()).toEqual(["C:\\Users\\dev\\.mcp.json", "C:\\Users\\dev\\acme\\.mcp.json"]);
    // a worktree outside the main checkout: the walk up from its root never meets the main checkout's parent
    const state = { project: { root: "D:\\wt\\fix", path: "D:\\wt\\fix" }, gitInit: null, session: {} } as unknown as Pick<ReviewState, "project" | "gitInit" | "workbenches" | "session">;
    const allowed = showAllowed(state, [], {}, "C:\\Users\\other", named.files());
    expect(showTarget(allowed, "C:\\Users\\dev\\.mcp.json", "win32", sameFs)).toEqual({ path: "C:\\Users\\dev\\.mcp.json" });
    expect(showTarget(allowed, "C:\\Users\\dev\\.mcp.json.bak", "win32", sameFs)).toEqual({ refused: "outside_project" });
    // the next list replaces it
    named.note({ type: "mcp_status", restartRequired: false, servers: [server("c", "C:\\Users\\dev\\acme\\.mcp.json")] } as unknown as EngineEvent);
    expect(named.files()).toEqual(["C:\\Users\\dev\\acme\\.mcp.json"]);
  });

  it("a file not on disk (a Write permission's new file) shows the nearest folder above it that is — when that is allowed", () => {
    const root = join(dir, "proj2");
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(dir, "notes"));
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), join(root, "out"));
    const real = (p: string) => realpathSync.native(p);
    const allowed = { roots: [root], files: [join(dir, "notes", "new.md"), join(dir, "gone", "x.md")] };
    expect(showTarget(allowed, join(root, "src", "new.ts"), here)).toEqual({ path: real(join(root, "src")) });
    expect(showTarget(allowed, join(root, "src", "a", "b", "new.ts"), here)).toEqual({ path: real(join(root, "src")) });
    expect(showTarget(allowed, join(root, "new.ts"), here)).toEqual({ path: real(root) });
    // a named file outside the folders: its folder is not shown (it could be any folder at all)
    expect(showTarget(allowed, join(dir, "notes", "new.md"), here)).toEqual({ refused: "not_found" });
    expect(showTarget({ roots: [root], files: [join(root, "src", "named.ts")] }, join(root, "src", "named.ts"), here)).toEqual({ path: real(join(root, "src")) });
    expect(showTarget(allowed, join(dir, "gone", "x.md"), here)).toEqual({ refused: "not_found" });
    // the nearest folder is a link out of the project: not shown
    expect(showTarget(allowed, join(root, "out", "new.ts"), here)).toEqual({ refused: "outside_project" });
    // nothing above it inside the folders
    expect(showTarget({ roots: [join(root, "missing")], files: [] }, join(root, "missing", "x.ts"), here)).toEqual({ refused: "not_found" });
  });

  it("a named file not on disk shows no folder outside the allowed ones — not System32 — and its folder only by the real path", () => {
    const asked: string[] = [];
    const disk: Record<string, string> = { "C:\\Windows\\System32": "C:\\Windows\\System32", "C:\\Users\\dev\\acme": "C:\\Users\\dev\\acme", "C:\\Users\\dev\\acme\\src": "C:\\Users\\dev\\acme\\src", "C:\\Users\\dev\\acme\\\u212Asrc": "C:\\Users\\dev\\acme\\\u212Asrc" };
    const fs = {
      realpath: (p: string) => {
        asked.push(p);
        const r = disk[p];
        if (r === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return r;
      },
    };
    const allowed = { roots: ["C:\\Users\\dev\\acme\\src"], files: ["C:\\Windows\\System32\\new.dll", "C:\\Users\\dev\\acme\\ksrc\\new.ts"] };
    expect(showTarget(allowed, "C:\\Windows\\System32\\new.dll", "win32", fs)).toEqual({ refused: "not_found" });
    expect(asked).not.toContain("C:\\Windows\\System32");
    // a Kelvin sign for the k is not the named file (only A–Z fold), so not its folder either
    expect(showTarget(allowed, "C:\\Users\\dev\\acme\\\u212Asrc\\new.ts", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(showTarget(allowed, "C:\\Users\\dev\\acme\\src\\new.ts", "win32", fs)).toEqual({ path: "C:\\Users\\dev\\acme\\src" });
  });

  it("matches folders part by part with only A–Z folded: a Kelvin sign walks its own name, not the allowed k folder", () => {
    // roots C:\proj and C:\proj\pkk; the page sends C:\proj\pk<U+212A>\x, where pk<U+212A> is a link to a share
    const read: string[] = [];
    const asked: string[] = [];
    const links: Record<string, string> = { "C:\\proj\\pk\u212A": "\\\\evil.example.com\\share" };
    const fs = { realpath: (p: string) => (asked.push(p), p), readlink: (p: string) => (read.push(p), links[p] ?? null) };
    const allowed = { roots: ["C:\\proj", "C:\\proj\\pkk"], files: [] };
    expect(showTarget(allowed, "C:\\proj\\pk\u212A\\x", "win32", fs)).toEqual({ refused: "outside_project" });
    expect(read).toContain("C:\\proj\\pk\u212A"); // its own name is read…
    expect(read).not.toContain("C:\\proj\\pkk"); // …never the allowed folder it folds to in JS
    expect(asked).toEqual([]);
    expect(revealTarget("C:\\proj", "pk\u212A/x", fs)).toEqual({ refused: "outside_project" });
    // the path-alone check: A–Z fold on Windows, nothing else does
    expect(partsBelow("C:\\proj\\pkk", "C:\\proj\\pk\u212A\\x", true)).toBeNull();
    expect(partsBelow("C:\\Proj\\PKK", "c:/proj/pkk/x", true)).toEqual(["x"]);
    expect(partsBelow("C:\\Users\\dev\\\u00C9t\u00E9", "C:\\Users\\dev\\\u00E9t\u00E9\\x", true)).toBeNull(); // É / é: NTFS's table, not JS's — refused
    expect(partsBelow("/work/Acme", "/work/acme/x", false)).toBeNull();
    expect(partsBelow("\\\\nas\\team", "//NAS/team/acme", true)).toEqual(["acme"]);
    expect(partsBelow("C:\\proj", "C:\\proj", true)).toEqual([]);
    expect(partsBelow("C:\\proj", "D:\\proj", true)).toBeNull();
    expect(partsBelow("C:\\proj", "C:\\project", true)).toBeNull();
    // a named file in another letter's case is not named
    expect(showTarget({ roots: [], files: ["C:\\Users\\dev\\\u00E9t\u00E9.json"] }, "C:\\Users\\dev\\\u00C9t\u00E9.json", "win32", { realpath: (p: string) => p })).toEqual({ refused: "outside_project" });
  });
});
