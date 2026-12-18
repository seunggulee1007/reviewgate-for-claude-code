/**
 * Which Monaco language colours a file: by extension, by exact file name, by name prefix. Pure (no Monaco import), so a
 * test can check it against the bundled grammars; monaco.ts adds the registry's own extensions for what this leaves out.
 * docs/syntax-language-spec.json is the spec the Mac app's SyntaxHighlighter shares (its Monaco column is checked here).
 * Monaco's basic-languages have no grammar for json / toml / diff / makefile / nix / cmake / nginx: monacoLanguages.ts
 * defines `CUSTOM_LANGUAGE_IDS`; none for erlang / haskell / zig (plain), and hcl / vue / svelte borrow the nearest.
 */

/** Grammars monacoLanguages.ts registers itself. */
export const CUSTOM_LANGUAGE_IDS = ["json", "toml", "diff", "makefile", "hashconf"] as const;

const group = (id: string, exts: string): [string, string][] => exts.split(" ").map((e) => [e, id]);

const BY_EXTENSION = new Map<string, string>([
  ...group("typescript", "ts tsx mts cts"),
  ...group("javascript", "js jsx mjs cjs"),
  ...group("json", "json jsonc json5 geojson webmanifest"),
  ...group("kotlin", "kt kts"),
  ...group("java", "java groovy gvy gradle"),
  ...group("swift", "swift"),
  ...group("python", "py pyi pyw"),
  ...group("go", "go"),
  ...group("rust", "rs"),
  ...group("ruby", "rb rake gemspec podspec"),
  ...group("php", "php"),
  ...group("cpp", "c h cpp cc cxx c++ hpp hh hxx h++"),
  ...group("objective-c", "m mm"),
  ...group("csharp", "cs csx"),
  ...group("fsharp", "fs fsx fsi ml mli"),
  ...group("dart", "dart"),
  ...group("lua", "lua"),
  ...group("perl", "pl pm"),
  ...group("r", "r"),
  ...group("scala", "scala sc sbt"),
  ...group("elixir", "ex exs"),
  ...group("clojure", "clj cljs cljc edn"),
  ...group("julia", "jl"),
  ...group("vb", "vb"),
  ...group("pascal", "pas"),
  ...group("tcl", "tcl"),
  ...group("shell", "sh bash zsh ksh fish"),
  ...group("powershell", "ps1 psm1 psd1"),
  ...group("bat", "bat cmd"),
  ...group("yaml", "yaml yml"),
  ...group("toml", "toml"),
  ...group("ini", "ini cfg conf properties editorconfig npmrc gitconfig xcconfig env"),
  ...group("hcl", "tf tfvars hcl"),
  ...group("xml", "xml plist xib storyboard svg xsd xsl xslt xaml csproj props targets entitlements"),
  ...group("html", "html htm xhtml vue svelte"),
  ...group("css", "css"),
  ...group("scss", "scss sass"),
  ...group("less", "less"),
  ...group("handlebars", "hbs"),
  ...group("twig", "twig"),
  ...group("markdown", "md markdown"),
  ...group("sql", "sql"),
  ...group("graphql", "graphql gql"),
  ...group("proto", "proto"),
  ...group("hashconf", "nix cmake nginx"),
  ...group("makefile", "mk"),
  ...group("dockerfile", "dockerfile"),
  ...group("diff", "diff patch"),
]);

const BY_FILENAME = new Map<string, string>([
  ["dockerfile", "dockerfile"], ["containerfile", "dockerfile"],
  ["makefile", "makefile"], ["gnumakefile", "makefile"],
  ["pipfile", "toml"], [".prettierrc", "json"], [".babelrc", "json"],
  ["cmakelists.txt", "hashconf"], ["nginx.conf", "hashconf"], ["jenkinsfile", "java"],
  ...["rakefile", "gemfile", "podfile", "fastfile", "brewfile", "vagrantfile"].map((n): [string, string] => [n, "ruby"]),
  ...[".gitignore", ".gitattributes", ".dockerignore", ".npmignore", ".bashrc", ".bash_profile", ".bash_aliases", ".zshrc",
    ".zprofile", ".zshenv", ".profile"].map((n): [string, string] => [n, "shell"]),
  ...[".editorconfig", ".npmrc", ".gitconfig", ".env"].map((n): [string, string] => [n, "ini"]),
]);

/** `Dockerfile.dev`, `.env.local`. */
const BY_PREFIX: [string, string][] = [["dockerfile.", "dockerfile"], [".env.", "ini"]];

/** The Monaco language id this table gives `path`, or null. */
export function monacoLanguageFor(path: string): string | null {
  const base = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  const exact = BY_FILENAME.get(base);
  if (exact) return exact;
  const dot = base.lastIndexOf(".");
  const byExt = dot >= 0 ? BY_EXTENSION.get(base.slice(dot + 1)) : undefined;
  if (byExt) return byExt;   // the real extension wins over a name prefix: `.env.d.ts` is TypeScript
  return BY_PREFIX.find(([p]) => base.startsWith(p))?.[1] ?? null;
}

/** Every language id the table can give. */
export function mappedLanguageIds(): Set<string> {
  return new Set([...BY_EXTENSION.values(), ...BY_FILENAME.values(), ...BY_PREFIX.map(([, id]) => id)]);
}

/** A makefile line that is a rule's target(s): words separated by spaces, then `:` (not `:=`). The words and the spaces between do not overlap, so a long run of spaces stays linear. */
export const MAKEFILE_TARGET = /^[\w.%/-]+(?:[ ]+[\w.%/-]+)*(?=[ ]*:(?!=))/;
