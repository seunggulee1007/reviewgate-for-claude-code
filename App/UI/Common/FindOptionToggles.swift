import SwiftUI
import ReviewGateCore

/// "Aa" / "W" / ".*" of a find bar (the diff's and the chat's), drawn as the project search's.
struct FindOptionToggles: View {
    @Binding var options: FindOptions
    /// The bar's name in the accessibility identifiers ("Find in diff").
    let prefix: String

    var body: some View {
        HStack(spacing: 3) {
            Toggle(isOn: $options.caseSensitive) { Text(verbatim: "Aa") }
                .help("Match case")
                .accessibilityLabel("Match case")
                .accessibilityIdentifier("\(prefix) match case")
            Toggle(isOn: $options.wholeWord) { Text(verbatim: "W").underline() }
                .help("Words")
                .accessibilityLabel("Words")
                .accessibilityIdentifier("\(prefix) whole word")
            Toggle(isOn: $options.regex) { Text(verbatim: ".*") }
                .help("Use regular expression")
                .accessibilityLabel("Use regular expression")
                .accessibilityIdentifier("\(prefix) regex")
        }
        .toggleStyle(.button)
        .controlSize(.small)
        .fixedSize()
    }
}
