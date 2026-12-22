import SwiftUI
import ReviewGateCore

// MARK: code-browser — docs/PROTOCOL.md §47: the File menu's Go to File (⌘P) and Find in Project (⇧⌘F), and what the
// window does when a project file opens or another view takes the diff pane. §65.9: Search Everywhere (⇧⇧ — no key
// equivalent can be a double Shift, so the item's title says it) and its Files / Classes tabs.

/// File › Go to File… / Find in Project… (in place of Print, which the app has nothing for).
struct CodeBrowserCommands: Commands {
    let focused: WorkbenchWindowEntry?

    var body: some Commands {
        CommandGroup(replacing: .printItem) {
            let store = focused?.store
            let hasProject = store?.menuState.hasProject == true
            Button(SearchEverywhereMenu.title) { store?.codeBrowser.showSearchEverywhere(.all) }
                .disabled(!hasProject)
                .help(hasProject ? Text("Press Shift twice — classes, files and symbols in one place") : Text("Open a project first"))
                .accessibilityIdentifier("File menu Search everywhere")
            Button("Go to File…") { store?.codeBrowser.showSearchEverywhere(.files) }
                .keyboardShortcut("p", modifiers: .command)
                .disabled(!hasProject)
                .accessibilityIdentifier("File menu Go to file")
            Button("Go to Class…") { store?.codeBrowser.showSearchEverywhere(.classes) }
                .keyboardShortcut("c", modifiers: [.command, .option, .shift])
                .disabled(!hasProject)
                .help(hasProject ? Text("Search Everywhere's Classes tab: a class, interface or enum by name or its camel humps") : Text("Open a project first"))
                .accessibilityIdentifier("File menu Go to class")
            Button("Find in Project…") {
                focused?.model.tab = .search
                store?.codeBrowser.presentSearch()
            }
            .keyboardShortcut("f", modifiers: [.command, .shift])
            .disabled(!hasProject)
            .accessibilityIdentifier("File menu Find in project")
            // MARK: file-edit (§83): the file on screen for a small edit, ⌘S while it is edited.
            Divider()
            let onReview = focused?.model.tab.showsReview == true   // the PRs tab hides the pane: nothing there to edit
            let editing = onReview && store?.menuState.isEditingFile == true
            Button(editing ? "Done Editing" : "Edit File") { FileEditing.menuItem(focused) }
                .keyboardShortcut("e", modifiers: .command)
                .disabled(!onReview || !editing && store?.menuState.canEditFile != true)
                .accessibilityIdentifier("File menu Edit file")
            Button("Save") { Task { await store?.saveEditedFile() } }
                .keyboardShortcut("s", modifiers: .command)
                .disabled(!editing)
                .accessibilityIdentifier("File menu Save file")
        }
    }
}

/// §65.9: File › "Search Everywhere…  ⇧⇧" — the key in the title (a menu item cannot take a double Shift as its key).
enum SearchEverywhereMenu {
    static var title: String { String(localized: "Search Everywhere…") + "  ⇧⇧" }
}

/// The window's side of the code browser: Go to File's sheet; an opened file shows the diff pane (expanded, on a review
/// tab); "Find in Project" brings the Search tab forward; a past round's or a live diff opened from elsewhere closes the file.
struct CodeBrowserObservers: ViewModifier {
    @Environment(AppState.self) private var store
    @Environment(WindowModel.self) private var model
    @Binding var tab: MainTab
    /// Expands a collapsed diff pane.
    let onShowFile: () -> Void

    func body(content: Content) -> some View {
        @Bindable var browser = store.codeBrowser
        content
            .sheet(isPresented: $browser.quickOpenShown) { SearchEverywhereSheet() }   // §65.9
            .onChange(of: browser.selection?.tick) { _, tick in
                guard tick != nil else { return }
                if !tab.showsReview { tab = .changes }
                onShowFile()
            }
            .onChange(of: store.fileEditor.file?.id) { _, id in   // MARK: file-edit (§83): the pane shows the editor
                guard id != nil else { return model.codeEditor = nil }
                if !tab.showsReview { tab = .changes }
                onShowFile()
            }
            .onChange(of: tab) { old, new in
                // The PRs tab takes the pane: unsaved text asks first; a file with nothing unsaved waits behind it, its undo
                // steps with it.
                guard new == .prs else { return }
                store.fileEditor.dropOpening()
                guard store.unsavedEditQuestion != nil else { return }
                tab = old
                Task { if await store.mayLeaveEditor() { tab = .prs } }
            }
            .onChange(of: browser.searchPresentTick) { _, _ in
                if tab != .search { tab = .search }
            }
            .onChange(of: store.historySelection) { _, selection in
                if selection != nil { store.closeProjectFile() }
            }
            .onChange(of: store.liveSelection) { _, selection in
                if selection != nil { store.closeProjectFile() }
            }
    }
}
