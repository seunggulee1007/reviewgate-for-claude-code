/**
 * MARK: wave4d w4d-windows — audit polish-08: the keyboard shortcuts of both apps, one table (docs/SHORTCUTS.md is its
 * text; the Mac's Core `ShortcutTable.swift` is the same rows — `shortcutTable.test.ts` and Core's `ShortcutTableTests`
 * hold all three to the same keys). Help › Keyboard Shortcuts shows it (components/dialogs/ShortcutsDialog.tsx).
 * `action` / `title` / `note` are the Mac's English keys (App/Localizable.xcstrings → ko.json).
 */
export type ShortcutRow = { action: string; mac: string; win: string; note?: string };
export type ShortcutSection = { title: string; note?: string; rows: ShortcutRow[] };

export const SHORTCUT_SECTIONS: ShortcutSection[] = [
  {
    title: "Project and window",
    rows: [
      { action: "Open Project…", mac: "⌘O", win: "Ctrl+O" },
      { action: "Switch Project…", mac: "⌘⇧O", win: "Ctrl+Shift+O" },
      { action: "Open in New Window…", mac: "⌘⇧N", win: "Ctrl+Shift+N" },
      { action: "New Window", mac: "⌘N", win: "Ctrl+N" }, // MARK: polish p-lifecycle (P1-chrome-06)
      { action: "Settings…", mac: "⌘,", win: "Ctrl+," },
    ],
  },
  // §69.4 / §74.4: the window with no project open — its four cards (NoProjectCards in App.tsx).
  {
    title: "Window with no project",
    note: "When a window has no project open",
    rows: [
      { action: "New Project · Start from a task · Open a folder… · Clone from Git", mac: "1 / 2 / 3 / 4", win: "1 / 2 / 3 / 4", note: "Each key opens it at once" },
      { action: "Move between the cards, then take the marked one", mac: "← → ↑ ↓ ↩", win: "← → ↑ ↓ Enter" },
    ],
  },
  // MARK: task-start (§63.4): the start screen of a project window (components/start/StartScreen.tsx).
  {
    title: "Start screen",
    note: "When a project window opens",
    rows: [
      { action: "Start now · Start from a task · Open a chat", mac: "1 / 2 / 3", win: "1 / 2 / 3" },
      { action: "Move through the choices and the recent chats, then open the marked one", mac: "↑ ↓ ↩", win: "↑ ↓ Enter" },
      { action: "Start now", mac: "Esc", win: "Esc" },
    ],
  },
  {
    title: "View",
    rows: [
      // Flow sweep 2.12: on Windows the same Ctrl+R is the prompt history's in the message box — the row says so.
      { action: "Refresh", mac: "⌘R", win: "Ctrl+R", note: "Outside the message box — in it, Ctrl+R searches the prompt history" },
      { action: "Toggle Sidebar", mac: "⌃⌘S", win: "Ctrl+B" },
      { action: "Toggle Folder Tree", mac: "⌃⌘E", win: "Ctrl+Shift+E" }, // §84: the "파일" column at the far left
      { action: "Toggle Diff Pane", mac: "⌘⇧D", win: "Ctrl+Shift+D" },
      { action: "Split Diff", mac: "⌥⌘L", win: "Ctrl+Alt+L", note: "A diff pane too narrow for two columns stays unified" }, // §34.11
      { action: "Toggle Agent Panel", mac: "⌥⌘A", win: "Ctrl+Alt+A" },
      { action: "Toggle Side Questions", mac: "⌥⌘S", win: "Ctrl+Alt+S" },
      { action: "Agent Board", mac: "⌥⌘B", win: "Ctrl+Alt+B" }, // MARK: wave5 w5-board (§43.1)
      { action: "Changes Tab", mac: "⌥⌘1", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "History Tab", mac: "⌥⌘2", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "PRs Tab", mac: "⌥⌘3", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "Search Tab", mac: "⌥⌘4", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "Jump to Latest", mac: "⌥⌘↓", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "Zoom In", mac: "⌘+", win: "Ctrl+=" }, // r2-review-flow (polish)
      { action: "Zoom Out", mac: "⌘-", win: "Ctrl+-" }, // r2-review-flow (polish)
      { action: "Actual Size", mac: "⌘0", win: "Ctrl+0" }, // r2-review-flow (polish)
      { action: "Toggle Terminal Panel", mac: "⌃`", win: "Ctrl+`", note: "Works inside a terminal too" }, // MARK: terminal-chat (§57.6) · terminal-win (§57.17)
    ],
  },
  {
    title: "Find",
    rows: [
      { action: "Find in Chat…", mac: "⌘F", win: "Ctrl+F" },
      { action: "Find in Diff…", mac: "⌥⌘F", win: "Ctrl+Alt+F" },
      { action: "Find Next", mac: "⌘G", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "Find Previous", mac: "⌘⇧G", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      // MARK: polish p-lifecycle (P1-chrome-10): the keys the menus had and the table did not
      // §65.9: Search Everywhere (IntelliJ's Double Shift) and its tabs; ⌘P / Ctrl+P is its Files tab
      { action: "Search Everywhere", mac: "⇧⇧", win: "Shift Shift", note: "Press Shift twice: classes, files and symbols in one place — Tab switches the tabs; an empty field lists the files opened lately. Not in a terminal" },
      { action: "Go to File…", mac: "⌘P", win: "Ctrl+P" },
      { action: "Go to Class…", mac: "⌥⌘⇧C", win: "Ctrl+Alt+Shift+C", note: "Search Everywhere's Classes tab — IntelliJ's ⌘O / Ctrl+N open a project and a window here" },
      { action: "Find in Project…", mac: "⌘⇧F", win: "Ctrl+Shift+F" },
    ],
  },
  // §62: go to definition / find references on a name in a diff or a file of the project; Back / Forward between the jumps
  {
    title: "Code navigation",
    rows: [
      // Core ShortcutTable.swift is the source of these rows (docs/SHORTCUTS.md "코드 탐색"); §62, §65.8
      { action: "Go to Definition", mac: "F12", win: "F12", note: "Or ⌘-click a name (Ctrl+click on Windows) — on the Mac when Settings › Review › Diff › ⌘-click on a name is Go to Definition" },
      { action: "Peek Definition", mac: "⌥F12", win: "Alt+F12", note: "The definition in a band under the line — the place you read stays. Mac: ⌘-click a name too (the default)" },
      { action: "Find References", mac: "⇧F12", win: "Shift+F12", note: "The results fill the bottom panel's References tab" },
      { action: "Next Reference", mac: "F4", win: "F4", note: "Opens it in the diff or the file view — one Back returns to where you were reading" },
      { action: "Previous Reference", mac: "⇧F4", win: "Shift+F4" },
      { action: "Symbols in This File", mac: "⌘F12", win: "Ctrl+F12", note: "Symbols in this file, filtered as you type — the outline indented" },
      { action: "Symbols in Project", mac: "⌥⌘⇧N", win: "Ctrl+Alt+Shift+N", note: "Search Everywhere's Symbols tab: a class, method or field by name or its camel humps (UsrSvc → UserService)" },
      { action: "Back", mac: "⌃-", win: "Alt+←" },
      { action: "Forward", mac: "⌃⇧-", win: "Alt+→" },
      { action: "Open in IDE", mac: "⌥⌘O", win: "Ctrl+Alt+O" },
    ],
  },
  {
    title: "Review",
    rows: [
      { action: "Accept", mac: "⌘⇧A", win: "Ctrl+Shift+A" },
      { action: "Accept All…", mac: "⌥⌘⇧A", win: "Ctrl+Alt+Shift+A", note: "Asks first only when a file was not looked at or is sensitive" }, // r2-review-flow M28
      { action: "Reject", mac: "⌘⇧R", win: "Ctrl+Shift+R", note: "Asks first" },
      { action: "Undo Accept", mac: "⌘⇧U", win: "—", note: "Mac app only" }, // MARK: polish p-lifecycle (P1-chrome-10)
      { action: "Next Pending File", mac: "⌘]", win: "Ctrl+]" },
      { action: "Previous Pending File", mac: "⌘[", win: "Ctrl+[" },
      { action: "Next Change", mac: "⌥⌘]", win: "Ctrl+Alt+]", note: "After a file’s last change, the next file" }, // §81.4
      { action: "Previous Change", mac: "⌥⌘[", win: "Ctrl+Alt+[", note: "Before a file’s first change, the previous file" }, // §81.4
      { action: "Add a review note on the selected line", mac: "⌥⌘N", win: "Ctrl+Alt+N" },
      { action: "Ask About Selection…", mac: "⌥⌘/", win: "Ctrl+Alt+/", note: "With lines selected in the review diff, the ask box opens under them instead of the side panel" }, // §80.1, as docs/SHORTCUTS.md
      // §83
      { action: "Edit this file", mac: "⌘E", win: "Ctrl+E", note: "In the diff or the project file view — the whole file opens at the line you are looking at" },
      { action: "Save the file you are editing", mac: "⌘S", win: "Ctrl+S" },
      { action: "Open in Editor", mac: "⌘⇧E", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "Copy Path", mac: "⌥⌘C", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
      { action: "Request Changes", mac: "⌘⇧C", win: "Ctrl+Shift+C" },
      { action: "Commit Accepted…", mac: "⌘⇧K", win: "Ctrl+Shift+K" },
      { action: "Create PR from this branch…", mac: "⌥⌘K", win: "—", note: "Mac app only" }, // r2-review-flow (polish)
    ],
  },
  {
    title: "Chat",
    rows: [
      { action: "New chat", mac: "⌘T", win: "Ctrl+T" },
      { action: "New Terminal Chat", mac: "⌃⌘T", win: "Ctrl+Alt+T", note: "On Windows while Terminal chat (preview) is on" }, // MARK: terminal-chat (§57.5) · terminal-win (§57.17)
      { action: "New Chat (Classic)", mac: "⌃⌥⌘T", win: "Ctrl+Alt+Shift+T", note: "On Windows while Terminal chat (preview) is on" }, // MARK: terminal-default (§57.7) · terminal-win (§57.17)
      { action: "New Chat in a Workbench…", mac: "⌥⌘T", win: "Ctrl+Alt+W", note: "Windows uses W: Ctrl+Alt+T is New Terminal Chat" }, // §9 New Chat in a Workbench
      { action: "Close Chat Tab", mac: "⌘⇧W", win: "Ctrl+Shift+W" },
      { action: "Chat tabs 1–9", mac: "⌘1…⌘9", win: "Ctrl+1…Ctrl+9" },
      // MARK: r2-chats-cards — polish PX-19 / P4-composer-05
      { action: "Reopen Closed Chat Tab", mac: "⌘⇧T", win: "Ctrl+Shift+T" },
      { action: "Show Next Chat Tab", mac: "⌃⇥", win: "Ctrl+Tab", note: "On Windows Ctrl+PgDn too" },
      { action: "Show Previous Chat Tab", mac: "⌃⇧⇥", win: "Ctrl+Shift+Tab", note: "On Windows Ctrl+PgUp too" },
      { action: "Chat History…", mac: "⌘Y", win: "Ctrl+H" },
      { action: "Send — while Claude works, add to the queue", mac: "⌘↩", win: "Ctrl+Enter" },
      { action: "Stop and send", mac: "⌥⌘↩", win: "Ctrl+Alt+Enter", note: "While Claude works, with a message typed" },
      { action: "Accept the pending files and send", mac: "⌘⇧↩", win: "Ctrl+Shift+Enter" },
      { action: "Stop", mac: "⌘.", win: "Ctrl+." },
      // MARK: wave6 w6-terminal — §44.1: the terminal's keys in the message box
      { action: "Stop", mac: "Esc", win: "Esc", note: "In the message box, while Claude works — messages Claude has not read come back into the box" }, // §56.2
      { action: "Commands", mac: "⌘/", win: "Ctrl+/" },
      { action: "Previous / next prompt", mac: "↑ / ↓", win: "↑ / ↓", note: "On the first / last line of the message box" },
      { action: "Switch the permission mode", mac: "⇧⇥", win: "Shift+Tab", note: "In the message box: default → accept edits → plan → auto" },
      { action: "Run the command in the background", mac: "⌃B", win: "Ctrl+B", note: "In an empty message box, while a command runs" }, // §52
      { action: "Edit the message in an external editor", mac: "⌃G", win: "Ctrl+G", note: "In the message box — each save comes back into it" }, // §56.3
      { action: "Search the prompt history", mac: "⌃R", win: "Ctrl+R", note: "In the message box — press it again for an older match" }, // §70.1
      { action: "Turn extended thinking on or off", mac: "⌥T", win: "Alt+T", note: "In the message box, for this chat — no effect on a model that always thinks" }, // §70.4
      { action: "Show or hide Claude's to-do checklist", mac: "⌃T", win: "Ctrl+Shift+L", note: "In the message box — /todos shows it too. On Windows Ctrl+T is New Chat" }, // §71.2
    ],
  },
  {
    title: "Permission and plan cards",
    note: "From an empty message box, or with the card focused — never while you type",
    rows: [
      { action: "Allow once", mac: "⌘↩", win: "Ctrl+Enter" },
      { action: "Allow for session", mac: "⌥⌘↩", win: "Ctrl+Alt+Enter" },
      { action: "Deny", mac: "⌘⌫", win: "Ctrl+Backspace" },
      { action: "Keep planning", mac: "Esc", win: "Esc", note: "Plan card" },
      // MARK: r2-chats-cards M24 (§33.10)
      { action: "Deny with the typed text as the instruction", mac: "↩", win: "Ctrl+Enter", note: "While a card waits, with a message typed — the send key" },
      { action: "Allow once · allow for session · deny with an instruction", mac: "1 / 2 / 3", win: "1 / 2 / 3", note: "With the card focused — a red card is never allowed by a digit" },
    ],
  },
  {
    title: "Side questions",
    note: "In a side thread's follow-up field",
    rows: [
      { action: "Send the conclusion to the main conversation", mac: "⌘↩", win: "Ctrl+Enter" },
      { action: "Add the conclusion as a review note", mac: "⌥⌘↩", win: "Ctrl+Alt+Enter" },
    ],
  },
];

/** The keys of a row on this platform. */
export const shortcutKeys = (row: ShortcutRow, platform: string): string => (platform === "darwin" ? row.mac : row.win);
