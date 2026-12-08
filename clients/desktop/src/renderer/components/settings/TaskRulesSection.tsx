/**
 * MARK: task-rules — docs/PROTOCOL.md §75.6 on Windows: Settings › Tasks › 규칙 (the Mac's `TaskRulesPane`). The list (name,
 * the pattern's first line) with 규칙 추가 / duplicate / delete / ↑↓, and a form for the chosen rule: 이름, 주소 형식 (one
 * pattern per line; a bad one says why inline), 업무 읽기 (+ the MCP server), 값 설명 (one row per variable the branch /
 * folder uses that the pattern does not capture), 기준 프로젝트, 기준 브랜치, 브랜치 이름, 폴더, 시작하는 곳, 시작하면 바로
 * 보내기 and 첫 프롬프트 (Reset). "시험해 보기" matches a pasted link against this rule and shows the captures and the names
 * it would make, the values not known yet as `{name}`. "규칙 만들기…" (the task sheet) lands here with a guessed pattern.
 */
import { useEffect, useState } from "react";
import type { AppSettings } from "../../../shared/ipc";
import { MAX_TASK_RULES, taskRulesOf, type TaskRule, type TaskRuleRead, type TaskRuleWhere } from "../../../shared/taskStartSettings";
import { t } from "../../i18n";
import { isEnter } from "../../ime";
import { useRecentEntries } from "../../recentProjects";
import { lastComponent, useStore } from "../../store";
import { pendingRuleDraft } from "../../taskRuleFlow";
import { matchPattern, patternError, patternLines, patternVariables, renderBranch, renderFolder, repoVariables, taskInputOf, templateVariables, BUILT_IN_VARIABLES } from "../../taskRules";
import { defaultTaskTemplate } from "../../taskStart";
import { folderTemplateWarning } from "../../taskStartPlan";

const newRuleId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function TaskRulesSection({ settings, servers }: { settings: AppSettings; servers: string[] }) {
  const saveSettings = useStore((s) => s.saveSettings);
  const rules = taskRulesOf(settings.taskRules);
  const [selected, setSelected] = useState<string | null>(rules[0]?.id ?? null);
  const rule = rules.find((r) => r.id === selected) ?? null;
  const save = (next: TaskRule[]) => void saveSettings({ taskRules: next });
  const full = rules.length >= MAX_TASK_RULES;

  const add = (pattern?: string) => {
    if (full) return;
    const r: TaskRule = { id: newRuleId(), name: "", match: pattern || "https://tasks.example.com/task/{id}", read: "none", branch: "feature/{id}", where: "workbench", autoSend: true };
    save([...rules, r]);
    setSelected(r.id);
  };
  // "규칙 만들기…" from the task sheet: a new rule with the pattern guessed from the pasted link (once).
  useEffect(() => {
    const pattern = pendingRuleDraft.pattern;
    if (pattern === null) return;
    pendingRuleDraft.pattern = null;
    add(pattern);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Partial<TaskRule>) => rule && save(rules.map((r) => (r.id === rule.id ? dropEmpty({ ...r, ...patch }) : r)));
  const at = rule ? rules.indexOf(rule) : -1;
  const move = (by: -1 | 1) => {
    if (at < 0 || at + by < 0 || at + by >= rules.length) return;
    const next = [...rules];
    [next[at], next[at + by]] = [next[at + by]!, next[at]!];
    save(next);
  };

  return (
    <section data-setting="taskRules" data-testid="Task rules">
      <h4>{t("Rules")}</h4>
      <div className="note">{t("A pasted task link that matches a rule's pattern starts the way the rule says — the first rule that matches wins.")}</div>
      <div className="rules-list" role="listbox" aria-label={t("Rules")} data-testid="Task rules list">
        {rules.length === 0 && <div className="note" style={{ padding: 6 }}>{t("No rules yet")}</div>}
        {rules.map((r) => (
          <button key={r.id} type="button" role="option" aria-selected={r.id === selected} className={r.id === selected ? "rules-row selected" : "rules-row"} title={r.match} onClick={() => setSelected(r.id)} data-testid="Task rule row">
            <span className="truncate bold">{r.name || t("Untitled rule")}</span>
            <span className="caption muted mono truncate">{patternLines(r.match)[0] ?? ""}</span>
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="small" disabled={full} title={full ? t("At most {0} rules", MAX_TASK_RULES) : t("A new rule at the end of the list")} onClick={() => add()} data-testid="Add task rule">{t("Add Rule")}</button>
        <button type="button" className="small" disabled={!rule || full} title={!rule ? t("Choose a rule first") : full ? t("At most {0} rules", MAX_TASK_RULES) : t("A copy of this rule under it")} onClick={() => rule && (save([...rules.slice(0, at + 1), { ...rule, id: newRuleId(), name: rule.name ? t("{0} copy", rule.name) : "" }, ...rules.slice(at + 1)]))} data-testid="Duplicate task rule">{t("Duplicate")}</button>
        <button type="button" className="small" disabled={!rule} title={rule ? t("Deletes this rule") : t("Choose a rule first")} onClick={() => rule && (save(rules.filter((r) => r.id !== rule.id)), setSelected(rules[at + 1]?.id ?? rules[at - 1]?.id ?? null))} data-testid="Delete task rule">{t("Delete")}</button>
        <span className="spacer" />
        <button type="button" className="small icon" disabled={at <= 0} title={at <= 0 ? t("Already first") : t("Move up — earlier rules are tried first")} aria-label={t("Move Up")} onClick={() => move(-1)} data-testid="Move task rule up">↑</button>
        <button type="button" className="small icon" disabled={at < 0 || at >= rules.length - 1} title={at < 0 || at >= rules.length - 1 ? t("Already last") : t("Move down")} aria-label={t("Move Down")} onClick={() => move(1)} data-testid="Move task rule down">↓</button>
      </div>
      {rule && <RuleForm key={rule.id} rule={rule} servers={servers} onChange={update} />}
    </section>
  );
}

/** Optional fields left empty are not stored (the settings guard keeps the rest bounded). */
function dropEmpty(r: TaskRule): TaskRule {
  const out = { ...r } as Record<string, unknown>;
  for (const k of ["mcpServer", "project", "base", "folder", "prompt"]) if (out[k] === "") delete out[k];
  if (r.fieldHints && Object.keys(r.fieldHints).length === 0) delete out.fieldHints;
  return out as TaskRule;
}

function RuleForm({ rule, servers, onChange }: { rule: TaskRule; servers: string[]; onChange: (patch: Partial<TaskRule>) => void }) {
  const recents = useRecentEntries().filter((e) => e.exists).map((e) => e.path);
  const [match, setMatch] = useState(rule.match);
  const matchError = match.trim() ? patternError(match) : t("Type at least one pattern");
  const captured = new Set(patternLines(rule.match).flatMap((p) => patternVariables(p)));
  const needHints = [...templateVariables(rule.branch), ...templateVariables(rule.folder ?? "")].filter((n, i, all) => all.indexOf(n) === i && !captured.has(n) && !(BUILT_IN_VARIABLES as readonly string[]).includes(n));
  const projects = rule.project && !recents.includes(rule.project) ? [rule.project, ...recents] : recents;
  const builtInPrompt = rule.prompt === undefined;
  const sameFolder = folderTemplateWarning(rule); // §82.4 item 7

  return (
    <div className="col rules-form" style={{ gap: 8 }} data-testid="Task rule form">
      <Row label={t("Name")} help={t("Shown on the task sheet as \"Rule: <name>\"")}>
        <Field value={rule.name} label={t("Name")} placeholder={t("Acme tracker")} onCommit={(v) => onChange({ name: v.trim() })} testId="Task rule name" />
      </Row>
      <Row label={t("Link pattern")} help={t("One pattern per line, e.g. https://tasks.example.com/task/{projectId}/{taskId} — {name} takes one part, {name*} the rest, * any text")}>
        <div className="col grow" style={{ gap: 3, minWidth: 0 }}>
          <textarea
            className="mono"
            rows={2}
            value={match}
            aria-label={t("Link pattern")}
            aria-invalid={matchError !== null}
            onChange={(e) => setMatch(e.target.value)}
            onBlur={() => matchError === null && match !== rule.match && onChange({ match })}
            data-testid="Task rule pattern"
          />
          {matchError && <span className="hint error" role="alert" data-testid="Task rule pattern error">{matchError}</span>}
        </div>
      </Row>
      <Row label={t("Read the task")} help={t("Don't read: only the link's values. GitHub: the issue through gh. MCP server: Claude reads it with that server's tools")}>
        <select value={rule.read} aria-label={t("Read the task")} onChange={(e) => onChange({ read: e.target.value as TaskRuleRead })} data-testid="Task rule read">
          <option value="none">{t("Don't read")}</option>
          <option value="github">GitHub</option>
          <option value="mcp">{t("MCP server")}</option>
        </select>
        {rule.read === "mcp" && (
          <>
            <Field value={rule.mcpServer ?? ""} label={t("MCP server")} placeholder="acme-tracker" onCommit={(v) => onChange({ mcpServer: v.trim() })} testId="Task rule MCP server" />
            <select value="" disabled={servers.length === 0} title={servers.length === 0 ? t("This project's session reported no MCP servers — type the server's name") : t("Choose an MCP server")} aria-label={t("Choose an MCP server")} onChange={(e) => e.target.value && onChange({ mcpServer: e.target.value })} data-testid="Task rule MCP server menu">
              <option value="">{t("Choose an MCP server")}</option>
              {servers.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </>
        )}
      </Row>
      {needHints.length > 0 && (
        <Row label={t("What the values mean")} help={t("Told to Claude when it reads the task, and shown when a value has to be typed")}>
          <div className="col grow" style={{ gap: 4, minWidth: 0 }}>
            {needHints.map((name) => (
              <div key={name} className="row" style={{ gap: 6 }}>
                <span className="mono" style={{ minWidth: 80 }}>{name}</span>
                <Field value={rule.fieldHints?.[name] ?? ""} label={name} placeholder={t("e.g. the task's project code")} onCommit={(v) => onChange({ fieldHints: { ...(rule.fieldHints ?? {}), [name]: v.trim() } })} testId={`Task rule hint ${name}`} />
              </div>
            ))}
          </div>
        </Row>
      )}
      <Row label={t("Base project")} help={t("The project the workbench or branch is made from — Automatic: the window's project, or the recent project whose remote is the task's repository")}>
        <select value={rule.project ?? ""} aria-label={t("Base project")} onChange={(e) => onChange({ project: e.target.value })} data-testid="Task rule project">
          <option value="">{t("Automatic")}</option>
          {projects.map((p) => <option key={p} value={p} title={p}>{lastComponent(p)}</option>)}
        </select>
      </Row>
      <Row label={t("Base Branch")} help={t("Fetched first, then the new branch starts from <remote>/<this>; empty: the remote's default branch")}>
        <Field value={rule.base ?? ""} label={t("Base Branch")} placeholder={t("Remote default branch")} onCommit={(v) => onChange({ base: v.trim() })} testId="Task rule base" />
      </Row>
      <Row label={t("Branch name")} help={t("{name} from the pattern or the read; {id} {title} {repo} too. Values are cleaned for git (spaces → -, no ..)")}>
        <Field value={rule.branch} label={t("Branch name")} placeholder="feature/{project}/{number}" onCommit={(v) => v.trim() && onChange({ branch: v.trim() })} testId="Task rule branch" />
      </Row>
      {/* MARK: task-changes — §82.4 item 7: the NEW folder each task gets; one without a per-task part is the same for every task */}
      {/* Any rule's task can start in a new folder from the sheet (§82.4 item 1): the field and its warning are there for a branch rule too. */}
      <Row label={t("New folder (per task)")} help={t("The new folder made when a task starts in a new folder (a git worktree) — any rule can, from the task sheet. {repoParent} {repo} {branch} {id} and the values. Empty: the workbench location setting, named after the branch")}>
        <div className="col grow" style={{ gap: 3, minWidth: 0 }}>
          <Field value={rule.folder ?? ""} label={t("New folder (per task)")} placeholder="{repoParent}/{repo}-{id}" onCommit={(v) => onChange({ folder: v.trim() })} testId="Task rule folder" />
          {sameFolder && (
            <div className="row" style={{ gap: 6 }} role="status" data-testid="Task rule folder warning">
              <span className="caption orange grow">{t("Every task gets the same folder")}</span>
              <button type="button" className="small" title={t("Adds {0} so each task gets its own folder: {1}", sameFolder.suffix, sameFolder.fix)} onClick={() => onChange({ folder: sameFolder.fix })} data-testid="Task rule folder fix">
                {t("Append {0}", sameFolder.suffix)}
              </button>
            </div>
          )}
        </div>
      </Row>
      <Row label={t("Starts in")} help={t("A new workbench (its own folder, branch and window), or a new branch in this window")}>
        <select value={rule.where} aria-label={t("Starts in")} onChange={(e) => onChange({ where: e.target.value as TaskRuleWhere })} data-testid="Task rule where">
          <option value="workbench">{t("A new workbench")}</option>
          <option value="branch">{t("A new branch in this window")}</option>
        </select>
      </Row>
      <label className="check" title={t("The first prompt is sent as the chat's first message; off: it waits in the message box")}>
        <input type="checkbox" checked={rule.autoSend} onChange={(e) => onChange({ autoSend: e.target.checked })} data-testid="Task rule auto send" />
        {t("Send it when it starts")}
      </label>
      <div className="row" style={{ gap: 8 }}>
        <span className="grow bold">{t("First prompt")}</span>
        <button type="button" className="small" disabled={builtInPrompt} title={builtInPrompt ? t("This is the built-in template") : t("Back to the built-in template")} onClick={() => onChange({ prompt: "" })} data-testid="Reset task rule prompt">{t("Reset")}</button>
      </div>
      <PromptField value={rule.prompt ?? defaultTaskTemplate()} onCommit={(v) => onChange({ prompt: v === defaultTaskTemplate() ? "" : v })} />
      <TryIt rule={rule} />
    </div>
  );
}

/** "시험해 보기": this rule against a pasted link — matched or not, the captures, the names (unknown values as {name}). */
function TryIt({ rule }: { rule: TaskRule }) {
  const [text, setText] = useState("");
  const input = taskInputOf(text);
  const captures = input ? patternLines(rule.match).map((p) => matchPattern(p, input)).find((c) => c !== null) ?? null : null;
  const base = useStore((s) => s.state.project?.root ?? s.state.project?.path ?? null) ?? rule.project ?? "/work/acme";
  const values = captures ? { ...repoVariables(base), ...captures } : {};
  const branch = captures ? renderBranch(rule.branch, values) : "";
  const folder = captures && rule.where === "workbench" && rule.folder ? renderFolder(rule.folder, { ...values, branch }) : "";
  return (
    <div className="col" style={{ gap: 4 }} data-testid="Task rule try it">
      <span className="bold">{t("Try It")}</span>
      <input type="text" className="mono" value={text} placeholder={t("Paste a task link or number")} aria-label={t("Try It")} title={t("Matches this rule only — nothing is started")} onChange={(e) => setText(e.target.value)} data-testid="Task rule try input" />
      {input && (
        <div className="caption col" style={{ gap: 2 }} role="status" data-testid="Task rule try result">
          {captures ? (
            <>
              <span className="green">{t("Matches")}</span>
              {Object.keys(captures).length > 0 && <span className="mono truncate">{Object.entries(captures).map(([k, v]) => `${k}=${v}`).join(" · ")}</span>}
              <span className="mono truncate" title={branch}>{t("Branch {0}", branch)}</span>
              {folder && <span className="mono truncate" title={folder}>{t("Folder {0}", folder)}</span>}
            </>
          ) : (
            <span className="orange">{t("Does not match this rule")}</span>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ label, help, children }: { label: string; help: string; children: React.ReactNode }) {
  return (
    <div className="field-row rules-field" title={help}>
      <span>{label}</span>
      <div className="row grow" style={{ gap: 6, minWidth: 0 }}>{children}</div>
    </div>
  );
}

/** A one-line field saved on blur / Enter. */
function Field(props: { value: string; label: string; placeholder: string; disabled?: boolean; title?: string; onCommit: (v: string) => void; testId: string }) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);
  const commit = () => draft !== props.value && props.onCommit(draft);
  return (
    <input
      type="text"
      className="mono grow"
      value={draft}
      placeholder={props.placeholder}
      aria-label={props.label}
      disabled={props.disabled}
      title={props.title}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => isEnter(e) && commit()}
      data-testid={props.testId}
    />
  );
}

function PromptField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <textarea
      className="mono"
      rows={5}
      value={draft}
      aria-label={t("First prompt")}
      title={t("{summary} is what Claude read; {id} {title} {url} and the rule's values too")}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      data-testid="Task rule prompt"
    />
  );
}
