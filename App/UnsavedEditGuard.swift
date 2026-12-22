import AppKit
import ReviewGateCore

// MARK: file-edit — docs/PROTOCOL.md §83.7: "…에 수정한 내용을 저장할까요?" as an alert. Core asks it on every way out of the
// editor (`AppState.mayLeaveEditor`); closing a window goes there too, quitting asks for every window before anything stops.

@MainActor
enum UnsavedEditAlert {
    /// The app is quitting: its questions are app-modal. A sheet would leave the other windows free to type in.
    private static var isQuitting = false

    private static func alert(_ question: UnsavedEditQuestion) -> NSAlert {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = question.title
        alert.informativeText = question.message
        return alert
    }

    /// On the window that holds the editor.
    static func ask(_ question: UnsavedEditQuestion, in window: NSWindow?) async -> UnsavedEditAnswer {
        let alert = alert(question)
        alert.addButton(withTitle: UnsavedEditQuestion.saveButton)
        alert.addButton(withTitle: UnsavedEditQuestion.cancelButton).keyEquivalent = "\u{1b}"
        let discard = alert.addButton(withTitle: UnsavedEditQuestion.discardButton)
        discard.hasDestructiveAction = true
        // ⌘D, as in every Mac app's save question.
        discard.keyEquivalent = "d"
        discard.keyEquivalentModifierMask = .command
        return switch await run(alert, in: window) {
        case .alertFirstButtonReturn: .save
        case .alertThirdButtonReturn: .discard
        default: .cancel
        }
    }

    /// "Saving…", until its task is cancelled (the save is done: nil) or the user stays or does not wait.
    static func waitForSave(_ notice: UnsavedEditQuestion, in window: NSWindow?) async -> UnsavedEditAnswer? {
        let alert = alert(notice)
        alert.alertStyle = .informational
        alert.addButton(withTitle: UnsavedEditQuestion.cancelButton).keyEquivalent = "\u{1b}"
        alert.addButton(withTitle: UnsavedEditQuestion.dontWaitButton)
        let panel = alert.window
        let response = await withTaskCancellationHandler { await run(alert, in: window) } onCancel: {
            Task { @MainActor in
                if let parent = panel.sheetParent { return parent.endSheet(panel, returnCode: .abort) }
                guard NSApp.modalWindow === panel else { return }
                NSApp.stopModal(withCode: .abort)
                // The modal loop looks at that only after an event.
                if let event = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
                    NSApp.postEvent(event, atStart: true)
                }
            }
        }
        return switch response {
        case .alertFirstButtonReturn: .cancel
        case .alertSecondButtonReturn: .discard
        default: nil
        }
    }

    /// A sheet on `window`; app-modal while quitting and without a window on screen — from the run loop, not from this main-queue
    /// job: what the alert waits for (a save's answer) needs the main queue.
    private static func run(_ alert: NSAlert, in window: NSWindow?) async -> NSApplication.ModalResponse {
        if !isQuitting, let window, window.isVisible { return await alert.beginSheetModal(for: window) }
        return await withCheckedContinuation { continuation in
            RunLoop.main.perform(inModes: [.default, .modalPanel]) {
                MainActor.assumeIsolated {
                    #if DEBUG
                    ScreenshotTour.hideIfQuiet(alert.window)
                    #endif
                    continuation.resume(returning: alert.runModal())
                }
            }
            CFRunLoopWakeUp(CFRunLoopGetMain())
        }
    }

    /// Every window with unsaved text, in front when it is asked about. False: the app stays.
    static func settleBeforeQuitting(_ stores: [AppState]) async -> Bool {
        isQuitting = true
        defer { isQuitting = false }
        return await AppState.settleUnsavedEdits(stores) { store, question in
            let entry = WorkbenchRegistry.shared.entry(for: store)
            #if DEBUG
            if ScreenshotTour.quiet { return await ask(question, in: entry?.window) }
            #endif
            SpaceDiagnostics.activate("unsaved-edit-guard")
            entry?.focus(reason: "unsaved-edit-guard")
            return await ask(question, in: entry?.window)
        }
    }
}
