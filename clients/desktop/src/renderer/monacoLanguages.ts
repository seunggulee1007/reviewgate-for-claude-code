/**
 * Monarch grammars for the languages Monaco's basic-languages do not have (languageMap.ts `CUSTOM_LANGUAGE_IDS`). Colours
 * only, small on purpose; token names are the ones the stock themes colour.
 */
import * as monaco from "monaco-editor/editor";
import { MAKEFILE_TARGET } from "./languageMap";

const string = /"(?:[^"\\]|\\.)*"|'[^']*'/;

function define(id: string, grammar: monaco.languages.IMonarchLanguage): void {
  monaco.languages.register({ id });
  monaco.languages.setMonarchTokensProvider(id, grammar);
}

// Do not import `monaco-editor/language/json`: it registers its own "json" and worker mapping, overriding this tokenizer.
define("json", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "type"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/\/\/.*$/, "comment"],
      [/\/\*/, "comment", "@comment"],
      [/[{}[\],:]/, "delimiter"],
    ],
    comment: [[/[^*]+/, "comment"], [/\*\//, "comment", "@pop"], [/\*/, "comment"]],
  },
});

define("toml", {
  tokenizer: {
    root: [
      [/#.*$/, "comment"],
      [/^\s*\[\[?[^\]]+\]\]?/, "type"],
      [/^\s*[\w."'-]+(?=\s*=)/, "variable"],
      [/"""/, "string", "@multiBasic"],
      [/'''/, "string", "@multiLiteral"],
      [string, "string"],
      [/\d{4}-\d\d-\d\d(?:[T ][\d:.]+(?:Z|[+-][\d:]+)?)?/, "number"],
      [/[+-]?(?:\d[\d_]*)(?:\.\d+)?(?:[eE][+-]?\d+)?|0x[\da-fA-F_]+/, "number"],
      [/\b(?:true|false)\b/, "keyword"],
    ],
    multiBasic: [[/[^"]+|"(?!"")/, "string"], [/"""/, "string", "@pop"]],
    multiLiteral: [[/[^']+|'(?!'')/, "string"], [/'''/, "string", "@pop"]],
  },
});

define("diff", {
  tokenizer: {
    root: [
      [/^(?:diff |index |--- (?:a\/|\/dev\/null)|\+\+\+ (?:b\/|\/dev\/null)).*$/, "comment"],
      [/^@@.*$/, "keyword"],
      [/^\+.*$/, "number"],
      [/^-.*$/, "invalid"],
    ],
  },
});

define("makefile", {
  keywords: ["include", "-include", "sinclude", "ifeq", "ifneq", "ifdef", "ifndef", "else", "endif", "define", "endef", "export", "unexport", "override", "vpath"],
  tokenizer: {
    root: [
      [/#.*$/, "comment"],
      [MAKEFILE_TARGET, "type"],
      [/^[\w.]+(?=\s*[:+?!]?=)/, "variable"],
      [/\$[({][^)}]*[)}]|\$[@<^?*%]/, "variable"],
      [/[a-zA-Z-]+/, { cases: { "@keywords": "keyword", "@default": "" } }],
      [string, "string"],
    ],
  },
});

// nix, cmake and nginx: # comments, strings, numbers, ${vars} and the commonest keywords of the three.
define("hashconf", {
  ignoreCase: true,
  keywords: [
    "if", "else", "elseif", "endif", "then", "in", "let", "with", "rec", "inherit", "import", "assert",
    "function", "endfunction", "macro", "endmacro", "foreach", "endforeach", "while", "endwhile", "set", "include", "option",
    "server", "location", "upstream", "http", "events", "listen", "server_name", "root", "return", "rewrite", "proxy_pass", "map",
    "true", "false", "null",
  ],
  tokenizer: {
    root: [
      [/#.*$/, "comment"],
      [/\$\{[^}]*\}|\$\w+/, "variable"],
      [/[a-zA-Z_][\w.-]*/, { cases: { "@keywords": "keyword", "@default": "" } }],
      [/"(?:[^"\\]|\\.)*"|'[^']*'/, "string"],
      [/\d+(?:\.\d+)?/, "number"],
    ],
  },
});
