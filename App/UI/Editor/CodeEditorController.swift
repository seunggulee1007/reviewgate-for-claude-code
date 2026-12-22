import AppKit
import ReviewGateCore

// MARK: file-edit — docs/PROTOCOL.md §83: the editor's text view. AppKit's own (undo, find bar, every text key, Korean input),
// with line numbers, the diff's colours and the file's own indentation. Nothing rewrites what is typed: no smart quotes or
// dashes, no correction, no completion. Only the lines on screen are laid out and coloured, so 20 000 lines stay fluid.

/// One text view with everything around it, kept by the window while the file is open: going to another tab and back keeps
/// the undo steps, the selection and the place.
@MainActor
final class CodeEditorController: NSObject, NSTextViewDelegate {
    static let font = NSFont.monospacedSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)   // the diff's (`DiffRow.font`)

    let scroll = NSScrollView()
    let view: CodeTextView
    private let ruler: LineNumberRuler
    private let undo = UndoManager()
    private(set) var lines = TextLineIndex()
    private var runs = SyntaxRuns()
    /// The line `reveal` is bringing to the middle.
    private var revealing: (offset: Int, focus: Bool)?
    /// What the layout manager has colours for now.
    private var coloured = NSRange(location: 0, length: 0)
    private var highlightTask: Task<Void, Never>?
    /// How long the last highlighting took: a long file is asked less often.
    private var highlightCost: Duration = .zero
    private let path: String
    private var dark = false
    private var wraps: Bool?
    /// The text as it is now, after every change and every composed syllable.
    var onChange: ((String) -> Void)?
    var textTick: Int?
    var caretTick: Int?
    /// §85.2: the problems the file has, and whether they may no longer fit the text (drawn faint) — each source apart (§85.10).
    private var marks = DiagnosticMarks.none
    /// The worst problem of each line (1-based): the gutter's mark.
    private(set) var worstByLine: [Int: DiagnosticSeverity] = [:]
    /// Lines whose every mark is dimmed: the gutter's mark is faint.
    private(set) var dimmedLines: Set<Int> = []
    /// The marks on screen, in the text view's coordinates: what is drawn, and what the hover says.
    private(set) var shownMarks: [ShownMark] = []
    private var tips: [NSView.ToolTipTag: String] = [:]
    /// The hover rects' owner: the views keep it, and it keeps the controller only weakly (no cycle through the views).
    private lazy var tipOwner = TipOwner(controller: self)
    private var tipRects: [NSRect] = []
    private var gutterTipRects: [NSRect] = []

    init(path: String, editable: Bool) {
        self.path = path
        let storage = NSTextStorage()
        let layout = NSLayoutManager()
        layout.allowsNonContiguousLayout = true   // only what is on screen is laid out
        storage.addLayoutManager(layout)
        let container = NSTextContainer(size: NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        layout.addTextContainer(container)
        view = CodeTextView(frame: .zero, textContainer: container)
        ruler = LineNumberRuler(scrollView: scroll, orientation: .verticalRuler)
        super.init()
        view.controller = self
        view.isEditable = editable
        view.isSelectable = true
        view.allowsUndo = editable
        view.delegate = self
        storage.delegate = self
        plainText()
        view.setAccessibilityLabel(String(localized: "Editing \(path)"))
        view.setAccessibilityIdentifier(editable ? "File editor text" : "Disk version text")

        scroll.documentView = view
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = .noBorder
        scroll.drawsBackground = true
        scroll.backgroundColor = .textBackgroundColor
        ruler.controller = self
        ruler.clientView = view
        ruler.clipsToBounds = true
        scroll.verticalRulerView = ruler
        scroll.hasVerticalRuler = true
        scroll.rulersVisible = true
        scroll.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: scroll.contentView)
        view.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(resized), name: NSView.frameDidChangeNotification, object: view)
    }

    /// Code, not prose: nothing macOS would change in it.
    private func plainText() {
        view.isRichText = false
        view.importsGraphics = false
        view.usesFontPanel = false
        view.isAutomaticQuoteSubstitutionEnabled = false
        view.isAutomaticDashSubstitutionEnabled = false
        view.isAutomaticTextReplacementEnabled = false
        view.isAutomaticSpellingCorrectionEnabled = false
        view.isAutomaticTextCompletionEnabled = false
        view.isAutomaticLinkDetectionEnabled = false
        view.isAutomaticDataDetectionEnabled = false
        view.isContinuousSpellCheckingEnabled = false
        view.isGrammarCheckingEnabled = false
        view.smartInsertDeleteEnabled = false
        view.enabledTextCheckingTypes = 0   // capitalisation and whatever else a system setting turns on
        view.inlinePredictionType = .no
        if #available(macOS 15.0, *) { view.writingToolsBehavior = .none }
        view.usesFindBar = true
        view.isIncrementalSearchingEnabled = true
        view.font = Self.font
        view.textColor = .textColor
        view.backgroundColor = .textBackgroundColor
        let paragraph = NSMutableParagraphStyle()
        paragraph.tabStops = []
        paragraph.defaultTabInterval = ("0" as NSString).size(withAttributes: [.font: Self.font]).width * 4
        view.defaultParagraphStyle = paragraph
        view.typingAttributes = [.font: Self.font, .foregroundColor: NSColor.textColor, .paragraphStyle: paragraph]
        view.textContainerInset = NSSize(width: 8, height: 6)
        view.isVerticallyResizable = true
        view.minSize = .zero
        view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
    }

    // MARK: Text

    private var storage: NSMutableString { view.textStorage?.mutableString ?? NSMutableString() }
    var indent: FileEditText.Indent = .spaces(4)

    /// The first text of an opened file.
    func load(_ text: String) {
        view.textStorage?.setAttributedString(NSAttributedString(string: text, attributes: view.typingAttributes))
        undo.removeAllActions()
        indent = FileEditText.indent(of: text, path: path)
        highlight(after: .zero)
        ruler.fit()
    }

    /// The text read again from disk: only the part that differs is replaced, so the caret and the place stay — and ⌘Z
    /// brings the earlier text back.
    func replace(with text: String) {
        endComposition()
        if let change = FileEditText.difference(storage, text as NSString) { edit(change.range, change.text) }
    }

    private func edit(_ range: NSRange, _ text: String) {
        let editable = view.isEditable
        view.isEditable = true
        defer { view.isEditable = editable }
        view.breakUndoCoalescing()   // a step of its own, not part of the typing before it
        undo.beginUndoGrouping()
        if view.shouldChangeText(in: range, replacementString: text) {
            view.textStorage?.replaceCharacters(in: range, with: NSAttributedString(string: text, attributes: view.typingAttributes))
            view.didChangeText()
        }
        undo.endUndoGrouping()
        view.breakUndoCoalescing()
    }

    /// The last syllable of Korean input is in the text before it is saved or asked about.
    func endComposition() {
        guard view.hasMarkedText() else { return }
        view.inputContext?.discardMarkedText()
        view.unmarkText()
        textChanged()
    }

    func textChanged() { onChange?(view.string) }

    func textDidChange(_ notification: Notification) {
        revealing = nil
        textChanged()
        coloured.length = 0
        colourVisible()
        ruler.fit()
        placeMarks()
        highlight(after: max(.milliseconds(250), highlightCost * 2))
    }

    func textViewDidChangeSelection(_ notification: Notification) {
        view.needsDisplay = true   // the caret's line
        ruler.needsDisplay = true
    }

    func undoManager(for view: NSTextView) -> UndoManager? { undo }

    // MARK: Keys

    /// Tab: to the next stop of the file's own indentation; over several lines it moves them. ⇧Tab moves them back.
    func tab(back: Bool) {
        let selection = view.selectedRange(), text = storage
        let several = selection.length > 0 && text.range(of: "\n", options: .literal, range: selection).location != NSNotFound
        if back || several {
            guard let moved = FileEditText.shiftLines(text, selection: selection, indent: indent, out: back) else { return }
            edit(moved.range, moved.text)
            view.setSelectedRange(moved.selection)
            return
        }
        let start = lines.start(ofLine: lines.line(at: selection.location))
        view.insertText(FileEditText.tab(indent, column: selection.location - start), replacementRange: selection)
    }

    func newline() {
        let selection = view.selectedRange()
        view.insertText(FileEditText.newline(in: storage, at: selection.location), replacementRange: selection)
    }

    /// The find bar (⌘F, ⌘G, ⇧⌘G).
    func find(_ action: NSTextFinder.Action) {
        let item = NSMenuItem()
        item.tag = action.rawValue
        view.window?.makeFirstResponder(view)
        view.performTextFinderAction(item)
    }

    // MARK: The caret's line

    var caretLine: Int { lines.line(at: view.selectedRange().location) }

    /// The caret at the first character of `line` (at `column`, 1-based UTF-16, when given), the line in the middle of the pane.
    func reveal(_ line: Int, column: Int? = nil, focus: Bool) {
        let start = lines.start(ofLine: line), text = storage
        var at = start
        if let column {
            while at < text.length, at - start < column - 1, text.character(at: at) != 0x0A { at += 1 }
        } else {
            while at < text.length, [0x20, 0x09].contains(text.character(at: at)) { at += 1 }
        }
        view.setSelectedRange(NSRange(location: at, length: 0))
        revealing = (start, focus)
        center()
        // The pane takes its size and the pane under it gives the keys up in the next moment: followed until then.
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            self?.center()
            self?.revealing = nil
        }
    }

    private func center() {
        guard let (offset, focus) = revealing, let window = view.window, let rect = lineRect(at: offset) else { return }
        if focus { window.makeFirstResponder(view) }
        let height = scroll.contentView.bounds.height
        let y = max(0, min(rect.midY - height / 2, max(0, view.frame.height - height)))
        view.scroll(NSPoint(x: 0, y: y))
    }

    /// The rows the line that starts at `offset` takes, across the whole view.
    func lineRect(at offset: Int) -> NSRect? {
        guard let layout = view.layoutManager, let container = view.textContainer else { return nil }
        let length = storage.length
        var rect: NSRect
        if offset >= length {
            layout.ensureLayout(for: container)
            rect = layout.extraLineFragmentRect
            if rect.height == 0, length > 0 { rect = layout.lineFragmentRect(forGlyphAt: layout.glyphIndexForCharacter(at: length - 1), effectiveRange: nil) }
            if rect.height == 0 { rect.size.height = Self.font.boundingRectForFont.height }
        } else {
            let line = storage.lineRange(for: NSRange(location: offset, length: 0))
            layout.ensureLayout(forCharacterRange: line)
            rect = layout.boundingRect(forGlyphRange: layout.glyphRange(forCharacterRange: line, actualCharacterRange: nil), in: container)
        }
        rect.origin.y += view.textContainerOrigin.y
        return NSRect(x: 0, y: rect.minY, width: view.bounds.width, height: rect.height)
    }

    /// The lines on screen, each with where it starts and its rows.
    func visibleLines() -> [(number: Int, rect: NSRect)] {
        guard let layout = view.layoutManager, let container = view.textContainer else { return [] }
        let visible = view.visibleRect.offsetBy(dx: 0, dy: -view.textContainerOrigin.y)
        let chars = layout.characterRange(forGlyphRange: layout.glyphRange(forBoundingRect: visible, in: container), actualGlyphRange: nil)
        let first = lines.line(at: chars.location), last = lines.line(at: NSMaxRange(chars))
        return (first...max(first, last)).compactMap { number in lineRect(at: lines.start(ofLine: number)).map { (number, $0) } }
    }

    // MARK: Problems (§85.2)

    /// A problem's place on screen.
    struct ShownMark {
        var rects: [NSRect]
        var severity: DiagnosticSeverity
        var hover: String
        var dimmed = false
    }

    /// The file's problems: wavy underlines, a gutter mark per line, the messages on hover.
    func setMarks(_ new: DiagnosticMarks) {
        guard new.diagnostics != marks.diagnostics || new.dimmedSources != marks.dimmedSources else { return }
        marks = new
        worstByLine = [:]
        var lit: Set<Int> = []
        for mark in new.diagnostics {
            worstByLine[mark.line] = min(worstByLine[mark.line] ?? .info, mark.severity)
            if !new.isDimmed(mark) { lit.insert(mark.line) }
        }
        dimmedLines = Set(worstByLine.keys).subtracting(lit)
        placeMarks()
    }

    /// F8 / ⇧F8: the caret to the next (previous) error or warning, round the file.
    func jumpToProblem(back: Bool) {
        let caret = view.selectedRange().location, line = lines.line(at: caret)
        guard let next = marks.next(after: line, column: caret - lines.start(ofLine: line) + 1, back: back) else {
            return NSSound.beep()
        }
        reveal(next.line, column: next.column, focus: true)
    }

    /// Where the marks on screen go, and their hovers; only the lines on screen are looked at.
    private func placeMarks() {
        defer {
            view.needsDisplay = true
            ruler.needsDisplay = true
        }
        guard !marks.diagnostics.isEmpty, let layout = view.layoutManager, let container = view.textContainer else {
            shownMarks = []
            return setTips([], gutter: [:])
        }
        let shown = visibleLines()
        guard let first = shown.first?.number, let last = shown.last?.number else {
            shownMarks = []
            return setTips([], gutter: [:])
        }
        let text = storage, origin = view.textContainerOrigin
        var placed: [ShownMark] = []
        for mark in marks.diagnostics where mark.line <= last && max(mark.line, mark.endLine) >= first {
            guard let range = DiagnosticPlace.range(of: mark, in: text, lines: lines) else { continue }
            var rects: [NSRect] = []
            let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            layout.enumerateEnclosingRects(forGlyphRange: glyphs, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container) { rect, _ in
                rects.append(rect.offsetBy(dx: origin.x, dy: origin.y))
            }
            if !rects.isEmpty {
                placed.append(ShownMark(rects: rects, severity: mark.severity, hover: DiagnosticsText.hover([mark]), dimmed: marks.isDimmed(mark)))
            }
        }
        shownMarks = placed
        var gutter: [Int: String] = [:]
        for line in shown where worstByLine[line.number] != nil {
            gutter[line.number] = DiagnosticsText.hover(marks.diagnostics.filter { $0.line == line.number })
        }
        setTips(placed, gutter: gutter)
    }

    /// The hover rects, set again only when they moved.
    private func setTips(_ placed: [ShownMark], gutter: [Int: String]) {
        let rects = placed.flatMap(\.rects)
        let offset = ruler.convert(NSPoint.zero, from: view).y
        let gutterRects = gutter.keys.sorted().compactMap { number -> (NSRect, String)? in
            guard let line = lineRect(at: lines.start(ofLine: number)), let hover = gutter[number] else { return nil }
            return (NSRect(x: 0, y: line.minY + offset, width: 12, height: line.height), hover)
        }
        guard rects != tipRects || gutterRects.map(\.0) != gutterTipRects else { return }
        tipRects = rects
        gutterTipRects = gutterRects.map(\.0)
        view.removeAllToolTips()
        ruler.removeAllToolTips()
        tips = [:]
        for mark in placed {
            for rect in mark.rects { tips[view.addToolTip(rect, owner: tipOwner, userData: nil)] = mark.hover }
        }
        for (rect, hover) in gutterRects { tips[ruler.addToolTip(rect, owner: tipOwner, userData: nil)] = hover }
    }

    /// The wavy underlines under the text in `rect`: red errors, yellow warnings, a faint dotted line for hints.
    func drawMarks(in rect: NSRect) {
        for mark in shownMarks {
            let alpha: CGFloat = mark.dimmed ? 0.4 : 1
            for line in mark.rects where line.intersects(rect) {
                let path = NSBezierPath()
                path.lineWidth = 1
                let bottom = line.maxY - 1, top = bottom - 2
                switch mark.severity {
                case .info:
                    NSColor.secondaryLabelColor.withAlphaComponent(0.6 * alpha).setStroke()
                    path.setLineDash([1, 2], count: 2, phase: 0)
                    path.move(to: NSPoint(x: line.minX, y: bottom))
                    path.line(to: NSPoint(x: line.maxX, y: bottom))
                case .error, .warning:
                    (mark.severity == .error ? NSColor.systemRed : NSColor.systemYellow).withAlphaComponent(alpha).setStroke()
                    var x = line.minX, up = true
                    path.move(to: NSPoint(x: x, y: bottom))
                    while x < line.maxX {
                        x = min(x + 2, line.maxX)
                        path.line(to: NSPoint(x: x, y: up ? top : bottom))
                        up.toggle()
                    }
                }
                path.stroke()
            }
        }
    }

    static func colour(_ severity: DiagnosticSeverity) -> NSColor {
        switch severity {
        case .error: .systemRed
        case .warning: .systemYellow
        case .info: .secondaryLabelColor
        }
    }

    // MARK: Look

    /// "Wrap lines", as the diff has it.
    func wrap(_ on: Bool) {
        guard on != wraps, let container = view.textContainer else { return }
        wraps = on
        let endless = CGFloat.greatestFiniteMagnitude
        scroll.hasHorizontalScroller = !on
        view.isHorizontallyResizable = !on
        container.widthTracksTextView = on
        if on {
            view.autoresizingMask = [.width]
            view.setFrameSize(NSSize(width: scroll.contentSize.width, height: view.frame.height))
            container.size = NSSize(width: scroll.contentSize.width - view.textContainerInset.width * 2, height: endless)
        } else {
            view.autoresizingMask = []
            container.size = NSSize(width: endless, height: endless)
        }
        view.needsLayout = true
        scrolled()
    }

    func colours(dark new: Bool) {
        guard new != dark || highlightTask == nil else { return }
        dark = new
        highlight(after: .zero)
    }

    /// Past this many lines the text stays plain, as in the diff (`SyntaxHighlighter.maxDocumentLines`).
    private func highlight(after delay: Duration) {
        highlightTask?.cancel()
        guard lines.count <= SyntaxHighlighter.maxDocumentLines else { return }
        highlightTask = Task { [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled, let self else { return }
            let text = view.string, dark = dark
            let began = ContinuousClock.now
            let language = await SyntaxHighlighter.shared.language(forPath: path)
            let new = await SyntaxHighlighter.shared.colorRuns(text, language: language, dark: dark)
            guard !Task.isCancelled else { return }   // typed meanwhile: the next one is on its way
            highlightCost = ContinuousClock.now - began
            runs = new
            coloured.length = 0
            colourVisible()
        }
    }

    @objc private func resized() {
        center()
        scrolled()
    }

    @objc private func scrolled() {
        colourVisible()
        placeMarks()
        ruler.needsDisplay = true
    }

    /// Colours the text on screen and a screen around it; nothing when it has them already.
    private func colourVisible() {
        guard let layout = view.layoutManager, let container = view.textContainer, storage.length > 0 else { return }
        func characters(_ rect: NSRect) -> NSRange {
            layout.characterRange(forGlyphRange: layout.glyphRange(forBoundingRect: rect, in: container), actualGlyphRange: nil)
        }
        let visible = view.visibleRect
        let shown = characters(visible)
        if coloured.length > 0, NSIntersectionRange(shown, coloured).length == shown.length { return }
        let range = characters(visible.insetBy(dx: 0, dy: -visible.height))
        layout.removeTemporaryAttribute(.foregroundColor, forCharacterRange: range)
        for run in runs.runs(in: range) {
            let part = NSIntersectionRange(NSRange(location: run.start, length: run.end - run.start), range)
            if part.length > 0 { layout.addTemporaryAttribute(.foregroundColor, value: Self.colour(run.rgb), forCharacterRange: part) }
        }
        coloured = range
    }

    private static var palette: [UInt32: NSColor] = [:]

    private static func colour(_ rgb: UInt32) -> NSColor {
        if let known = palette[rgb] { return known }
        let made = NSColor(srgbRed: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
        palette[rgb] = made
        return made
    }
}

extension CodeEditorController {
    func tip(_ tag: NSView.ToolTipTag) -> String { tips[tag] ?? "" }

    /// What the hover rects ask for their text.
    final class TipOwner: NSObject, NSViewToolTipOwner {
        private weak var controller: CodeEditorController?
        init(controller: CodeEditorController) { self.controller = controller }

        func view(_ view: NSView, stringForToolTip tag: NSView.ToolTipTag, point: NSPoint, userData data: UnsafeMutableRawPointer?) -> String {
            MainActor.assumeIsolated { controller?.tip(tag) ?? "" }
        }
    }
}

extension CodeEditorController: @preconcurrency NSTextStorageDelegate {
    /// Every change, an undo and a composed syllable among them: the line numbers and the colours move with the text.
    func textStorage(_ textStorage: NSTextStorage, didProcessEditing editedMask: NSTextStorageEditActions, range editedRange: NSRange, changeInLength delta: Int) {
        guard editedMask.contains(.editedCharacters) else { return }
        lines.edit(textStorage.mutableString, edited: editedRange, delta: delta)
        runs.edit(edited: editedRange, delta: delta)
    }
}

/// The text view: the file's indentation for Tab and Return, the caret's line tinted, a menu without the substitutions.
final class CodeTextView: NSTextView {
    weak var controller: CodeEditorController?
    /// The lines (1-based) tinted as changed: the version on disk beside the user's.
    var markedLines = IndexSet() { didSet { needsDisplay = true } }

    override func insertTab(_ sender: Any?) { controller?.tab(back: false) }

    /// F8 / ⇧F8: the next or previous problem (§85.2).
    override func keyDown(with event: NSEvent) {
        if event.specialKey == .f8, event.modifierFlags.intersection([.command, .option, .control]).isEmpty, let controller {
            return controller.jumpToProblem(back: event.modifierFlags.contains(.shift))
        }
        super.keyDown(with: event)
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        controller?.drawMarks(in: dirtyRect)
    }
    override func insertBacktab(_ sender: Any?) { controller?.tab(back: true) }
    override func insertNewline(_ sender: Any?) { controller?.newline() }

    /// "Add full stop with double space" asks only the system setting, no property of the view: the second space comes as ". " in the
    /// place of the first. Here it is a space.
    override func insertText(_ string: Any, replacementRange: NSRange) {
        let text = (string as? NSAttributedString)?.string ?? string as? String, caret = selectedRange()
        if text == ". ", caret.length == 0, !hasMarkedText(), replacementRange.length == 1, NSMaxRange(replacementRange) == caret.location,
           (self.string as NSString).substring(with: replacementRange) == " " {
            return super.insertText(" ", replacementRange: caret)
        }
        super.insertText(string, replacementRange: replacementRange)
    }

    /// Esc would open AppKit's word completion: it closes the find bar, else does nothing.
    override func complete(_ sender: Any?) { cancelOperation(sender) }
    override func cancelOperation(_ sender: Any?) {
        guard let scroll = enclosingScrollView, scroll.isFindBarVisible else { return }
        scroll.isFindBarVisible = false
    }

    /// AppKit tells no one of the syllable being composed: it counts as typed, so nothing replaces or drops it.
    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
        controller?.textChanged()
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        for (title, action) in [(String(localized: "Cut"), #selector(cut(_:))), (String(localized: "Copy"), #selector(copy(_:))),
                                (String(localized: "Paste"), #selector(paste(_:))), (String(localized: "Select All"), #selector(selectAll(_:)))] {
            if !isEditable, action == #selector(cut(_:)) || action == #selector(paste(_:)) { continue }
            menu.addItem(withTitle: title, action: action, keyEquivalent: "")
        }
        return menu
    }

    override func drawBackground(in rect: NSRect) {
        super.drawBackground(in: rect)
        guard let controller else { return }
        if isEditable {
            NSColor.labelColor.withAlphaComponent(0.05).setFill()
            let caret = controller.lines.start(ofLine: controller.caretLine)
            if selectedRange().length == 0, let line = controller.lineRect(at: caret), line.intersects(rect) { line.fill(using: .sourceOver) }
        }
        guard !markedLines.isEmpty else { return }
        NSColor.systemOrange.withAlphaComponent(0.20).setFill()
        for line in controller.visibleLines() where markedLines.contains(line.number) { line.rect.fill(using: .sourceOver) }
    }
}

/// The line numbers, as wide as the diff's gutter or the longest number.
final class LineNumberRuler: NSRulerView {
    weak var controller: CodeEditorController?
    private static let font = CodeEditorController.font

    override var isFlipped: Bool { true }
    override var requiredThickness: CGFloat { ruleThickness }

    func fit() {
        let digits = String(repeating: "0", count: String(controller?.lines.count ?? 1).count) as NSString
        let width = max(DiffRow.gutterWidth, ceil(digits.size(withAttributes: [.font: Self.font]).width) + 16)
        if width != ruleThickness { ruleThickness = width }
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.textBackgroundColor.setFill()
        dirtyRect.fill()
        drawHashMarksAndLabels(in: dirtyRect)
    }

    override func drawHashMarksAndLabels(in rect: NSRect) {
        guard let controller else { return }
        let caret = controller.view.isEditable ? controller.caretLine : 0
        let offset = convert(NSPoint.zero, from: controller.view).y
        for line in controller.visibleLines() {
            if let worst = controller.worstByLine[line.number] {   // §85.2: the line's worst problem
                CodeEditorController.colour(worst).withAlphaComponent(controller.dimmedLines.contains(line.number) ? 0.4 : 1).setFill()
                NSBezierPath(ovalIn: NSRect(x: 4, y: line.rect.minY + offset + (min(line.rect.height, 18) - 6) / 2, width: 6, height: 6)).fill()
            }
            let text = String(line.number) as NSString
            let attributes: [NSAttributedString.Key: Any] = [.font: Self.font, .foregroundColor: line.number == caret ? NSColor.labelColor : NSColor.secondaryLabelColor]
            let size = text.size(withAttributes: attributes)
            text.draw(at: NSPoint(x: ruleThickness - size.width - 6, y: line.rect.minY + offset), withAttributes: attributes)
        }
    }
}
