import PlimailKit
import SwiftUI

/// The mails of a conversation in the reader, the newest on top; a tap shows that mail.
struct ThreadStrip: View {
    let messages: [MessageSummary]
    let selected: String
    let ownAddresses: Set<String>
    let select: (MessageSummary) -> Void
    @State private var expanded = false
    @Environment(\.timeFormat) private var timeFormat

    private static let collapsedCount = 4

    private var shown: [MessageSummary] {
        expanded ? messages : Array(messages.prefix(Self.collapsedCount))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Conversation · \(messages.count) mails")
                .plimailFont(13, weight: .semibold)
                .foregroundStyle(Color.ink2)
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .padding(.bottom, 4)
                .accessibilityAddTraits(.isHeader)
            ForEach(shown) { message in
                Button { select(message) } label: { line(message) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("threadMessage")
            }
            if messages.count > shown.count {
                Button { expanded = true } label: {
                    Text("Afficher les \(messages.count) mails")
                        .plimailFont(13, weight: .medium)
                        .foregroundStyle(Color.info)
                        .padding(.horizontal, 12)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
    }

    private func line(_ message: MessageSummary) -> some View {
        let chosen = message.id == selected
        return HStack(alignment: .top, spacing: 8) {
            Circle()
                .fill(message.isRead ? Color.clear : Color.info)
                .frame(width: 8, height: 8)
                .padding(.top, 6)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(message.listName(ownAddresses: ownAddresses))
                        .plimailFont(14, weight: message.isRead ? .regular : .semibold)
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if let date = message.date {
                        Text(date.listLabel(timeFormat)).plimailFont(12).foregroundStyle(Color.ink2)
                    }
                }
                if let snippet = message.snippet, !snippet.isEmpty {
                    Text(snippet).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .background(chosen ? Color.selected.opacity(0.5) : Color.clear)
        .contentShape(Rectangle())
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}
