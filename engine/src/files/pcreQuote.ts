/** No imports: the Windows renderer bundles this file too. */
export const escapeLiteral = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The engine's PCRE quotes `\Q…\E` (no `\E`: to the end) and skips a stray `\E`; a JavaScript RegExp reads "Q" and "E".
 * Outside a character class the quoted text becomes its escaped literal; a class is left as written.
 * For the engine's check of a `regex` query and, in the clients, the check before sending and the rows' marks (§47).
 */
export function unquoted(source: string): string {
  let out = "";
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === "\\") {
      const next = source[i + 1];
      if (next === "Q") {
        const end = source.indexOf("\\E", i + 2);
        const stop = end < 0 ? source.length : end;
        out += inClass ? source.slice(i, stop + 2) : escapeLiteral(source.slice(i + 2, stop));
        i = stop + 1;
      } else {
        if (inClass || next !== "E") out += source.slice(i, i + 2);
        i++;
      }
      continue;
    }
    out += c;
    if (inClass) {
      // `[:alpha:]` does not close the class.
      const posix = /^\[:\^?[a-z]+:\]/.exec(source.slice(i))?.[0];
      if (posix) {
        out += posix.slice(1);
        i += posix.length - 1;
      } else if (c === "]") inClass = false;
    } else if (c === "[") {
      inClass = true;
      // `]` right after `[` / `[^` is a character of the class.
      const first = /^\^?\]/.exec(source.slice(i + 1))?.[0] ?? "";
      out += first;
      i += first.length;
    }
  }
  return out;
}
