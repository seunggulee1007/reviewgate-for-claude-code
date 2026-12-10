/**
 * MARK: crash-report — the last run's crash, in every window's banner stack until it is sent or closed (src/main/main.ts
 * `installCrashNotice`; the Mac's CrashReportBanner.swift):
 *   "ReviewGate가 지난번에 예기치 않게 종료됐어요" · "uncaughtException: TypeError: … · ReviewGate 0.6.2"
 *   [오류 보내기] [전체 보고서 복사] [닫기]
 * Send Error opens a new GitHub issue with the title and body filled in (masked, under 7,000 characters) — the user reviews
 * and submits; Copy Full Report copies all of it.
 */
import { useEffect, useState } from "react";
import type { CrashNotice } from "../../shared/ipc";
import { t } from "../i18n";

/** The notice from main, kept current (null: none). */
export function useCrashNotice(): CrashNotice | null {
  const [notice, setNotice] = useState<CrashNotice | null>(null);
  useEffect(() => {
    const rg = window.rg;
    let live = true;
    void rg.crashNotice?.().then((n) => live && setNotice(n));
    const off = rg.onCrashNotice?.((n) => setNotice(n));
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return notice;
}

export type CrashNoticeActions = { send: () => void; copy: () => void; close: () => void };

const bridgeActions: CrashNoticeActions = {
  send: () => void window.rg.sendCrashReport?.(),
  copy: () => void window.rg.copyCrashReport?.(),
  close: () => void window.rg.closeCrashNotice?.(),
};

/** The banner for a notice (props only — tested with react-dom/server). */
export function CrashNoticeView({ notice, actions }: { notice: CrashNotice; actions: CrashNoticeActions }) {
  return (
    <div className="banner orange" role="status" data-testid="Crash notice">
      <span className="grow update-text">
        <strong className="update-title">{t("ReviewGate quit unexpectedly last time")}</strong>
        <span className="update-detail" data-testid="Crash notice detail">{`${notice.headline} · ReviewGate ${notice.version}`}</span>
      </span>
      <span className="update-actions">
        <button type="button" className="small primary" onClick={actions.send} title={t("Opens a new GitHub issue with the crash filled in — review it, then submit")} data-testid="Crash report send">
          {t("Send Error")}
        </button>
        <button type="button" className="small" onClick={actions.copy} title={t("Copies the whole report (home folders and identifiers masked) and the diagnostics")} data-testid="Crash report copy">
          {t("Copy Full Report")}
        </button>
        <button type="button" className="small" onClick={actions.close} title={t("Hide this notice — this crash is not brought up again")} data-testid="Crash report close">
          {t("Close")}
        </button>
      </span>
    </div>
  );
}

export function CrashNoticeBanner() {
  const notice = useCrashNotice();
  return notice ? <CrashNoticeView notice={notice} actions={bridgeActions} /> : null;
}
