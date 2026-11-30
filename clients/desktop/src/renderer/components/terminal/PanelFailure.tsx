/**
 * Flow sweep 5.1: a shell or Run command of the bottom panel that did not start — the panel's own words first, the raw
 * error under "Details" (selectable, so it can be copied); the line form keeps it in the tooltip where a bar has no room.
 */
import { t } from "../../i18n";
import type { PanelStartFailure } from "../../terminalStrip";

export function PanelFailure(props: { failure: PanelStartFailure; testId?: string }) {
  const { message, detail } = props.failure;
  return (
    <span className="panel-failure col" data-testid={props.testId ?? "Panel failure"}>
      <span className="orange" role="status">{message}</span>
      {detail && (
        <details className="panel-failure-detail">
          <summary title={t("Show the error")}>{t("Details")}</summary>
          <code className="selectable" data-testid="Panel failure detail">{detail}</code>
        </details>
      )}
    </span>
  );
}

export function PanelFailureLine(props: { failure: PanelStartFailure; testId?: string }) {
  const { message, detail } = props.failure;
  return (
    <span className="caption orange truncate" role="status" title={detail ? `${message}\n${detail}` : message} data-testid={props.testId}>
      {message}
    </span>
  );
}
