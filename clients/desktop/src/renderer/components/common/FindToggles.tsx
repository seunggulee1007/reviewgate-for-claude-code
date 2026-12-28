/** "Aa" / "W" / ".*" of a find bar (the diff's and the chat's). */
import type { FindOptions } from "../../findPattern";
import { t } from "../../i18n";

const TOGGLES = [
  { key: "caseSensitive", label: "Match case", id: "match case", glyph: "Aa" },
  { key: "wholeWord", label: "Words", id: "whole word", glyph: <u>W</u> },
  { key: "regex", label: "Use regular expression", id: "regex", glyph: ".*" },
] as const;

export function FindToggles(props: { options: FindOptions; onChange: (options: FindOptions) => void; prefix: string }) {
  return (
    <>
      {TOGGLES.map(({ key, label, id, glyph }) => (
        <button
          key={key}
          type="button"
          className="find-toggle"
          aria-pressed={props.options[key]}
          onClick={() => props.onChange({ ...props.options, [key]: !props.options[key] })}
          title={t(label)}
          aria-label={t(label)}
          data-testid={`${props.prefix} ${id}`}
        >
          {glyph}
        </button>
      ))}
    </>
  );
}
