/**
 * MARK: guide — docs/PROTOCOL.md §79.7: Settings › Review › 해설 — the automatic guide after each turn (`guideAuto`), the
 * languages the user reads fluently (`guideKnownLanguages`, §79.6: chips, and a list to add one) and what a file in one of
 * them gets (`guideKnownDetail`), and "diff에 해설 보이기" (this app's `rg.guide.showInDiff`, not the engine's).
 */
import { GUIDE_LANGUAGES } from "@reviewgate/engine";
import type { AppSettings } from "../../../shared/ipc";
import { guideKnownDetailOf, guideKnownLanguagesOf } from "../../../shared/guideSettings";
import { useGuide } from "../../guideStore";
import { t } from "../../i18n";
import { useStore } from "../../store";
import "../guide/guide.css";

const nameOf = (id: string): string => GUIDE_LANGUAGES.find((l) => l.id === id)?.name ?? id;

export function GuideSettingsSection({ settings }: { settings: AppSettings }) {
  const save = useStore((s) => s.saveSettings);
  const patch = (p: Partial<AppSettings>) => void save(p);
  const showInDiff = useGuide((s) => s.showInDiff);
  const setShowInDiff = useGuide((s) => s.setShowInDiff);
  const known = guideKnownLanguagesOf(settings.guideKnownLanguages);
  const detail = guideKnownDetailOf(settings.guideKnownDetail);
  const rest = GUIDE_LANGUAGES.filter((l) => !known.includes(l.id));
  const detailOff = known.length === 0 ? t("Add a language you know first") : null;
  return (
    <section data-setting="guide">
      <h4>{t("Guide")}</h4>
      <label className="check" data-setting="guideAuto">
        <input type="checkbox" checked={settings.guideAuto !== false} onChange={(e) => patch({ guideAuto: e.target.checked })} data-testid="Guide auto" aria-label={t("Write a guide after each turn")} />
        {t("Write a guide after each turn")}
      </label>
      <div className="note">{t("After each turn a read-only side question reads the change and writes, for each file, what it does and how careful to be — and for each hunk its risks and, in a language you do not know, the syntax. It costs as a side question does. Off: \"Write the guide\" in the Changes list's ⋯ writes one when you ask.")}</div>
      <div className="field-row" data-setting="guideKnownLanguages">
        <span>{t("Languages I know")}</span>
        <div className="guide-langs" data-testid="Guide known languages">
          {known.map((id) => (
            <span key={id} className="pill gray guide-lang">
              {nameOf(id)}
              <button
                type="button"
                className="guide-lang-x"
                onClick={() => patch({ guideKnownLanguages: known.filter((k) => k !== id) })}
                aria-label={t("Remove {0}", nameOf(id))}
                title={t("Remove {0} from the languages you know", nameOf(id))}
                data-testid={`Guide known remove ${id}`}
              >
                ×
              </button>
            </span>
          ))}
          <select
            value=""
            disabled={rest.length === 0}
            onChange={(e) => {
              if (e.target.value) patch({ guideKnownLanguages: [...known, e.target.value] });
            }}
            aria-label={t("Add a language you know")}
            title={rest.length === 0 ? t("Every language is in your list") : t("Add a language you know")}
            data-testid="Guide known add"
          >
            <option value="">{t("Add a language…")}</option>
            {rest.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field-row" data-setting="guideKnownDetail">
        <span>{t("For languages I know:")}</span>
        <select
          value={detail}
          disabled={detailOff !== null}
          onChange={(e) => patch({ guideKnownDetail: e.target.value === "off" ? "off" : "risks" })}
          aria-label={t("For languages I know:")}
          title={detailOff ?? t("What a file in a language you know gets")}
          data-testid="Guide known detail"
        >
          <option value="risks">{t("Risks only")}</option>
          <option value="off">{t("No guide")}</option>
        </select>
      </div>
      <div className="note">{t("A file in a language you know gets its summary, level and risks only — or no guide at all. A change applies at once to the guides already written.")}</div>
      <label className="check" data-setting="guideShowInDiff">
        <input type="checkbox" checked={showInDiff} onChange={(e) => setShowInDiff(e.target.checked)} data-testid="Guide show in diff setting" aria-label={t("Show the guide in the diff")} />
        {t("Show the guide in the diff")}
      </label>
      <div className="note">{t("Off: the rows over the code and the risk marks beside the lines go; the file header's line, the list marks and the overview stay.")}</div>
    </section>
  );
}
