import PlimailKit
import SwiftUI

/// A mail of the open conversation as the reader lists it, and the folder it sits in once the server has said.
struct ReaderMail: Identifiable, Hashable {
    var summary: MessageSummary
    var folder: String?

    var id: String { summary.id }
}

/// « Archives », « Envoyés »: where a mail of the conversation is when it is not in the folder the list shows.
struct FolderTag: View {
    let text: String

    var body: some View {
        Text(text)
            .plimailFont(11, weight: .medium)
            .foregroundStyle(Color.ink2)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 7)
            .frame(minHeight: 20)
            .background(Color.surface2, in: Capsule())
            .overlay(Capsule().stroke(Color.line, lineWidth: 1))
            .accessibilityIdentifier("folderTag")
    }
}

/// A mail of the conversation that is not the open one: who, where it sits if elsewhere, a line of it and when. A tap
/// opens it in place.
struct ReaderMailRow: View {
    let mail: MessageSummary
    let place: String?
    let ownSent: Bool
    let ownAddresses: Set<String>
    /// Whose decoration the avatar wears (nil: none, as in Junk, where a sender may be spoofed).
    var decorationAddress: String?
    let open: () -> Void
    @Environment(\.timeFormat) private var timeFormat
    @Environment(\.dynamicTypeSize) private var typeSize

    private var name: String { ownSent ? String(localized: "Moi") : mail.listName(ownAddresses: ownAddresses) }
    private var lines: Int { typeSize.isAccessibilitySize ? 3 : 1 }

    var body: some View {
        Button(action: open) {
            HStack(alignment: .top, spacing: 10) {
                InitialAvatar(initial: name.first.map { String($0).uppercased() } ?? "?", size: 32)
                    .decorated(address: decorationAddress, size: 32)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(name)
                            .plimailFont(14, weight: mail.isRead ? .regular : .semibold)
                            .foregroundStyle(Color.ink)
                            .lineLimit(lines)
                        if let place { FolderTag(text: place) }
                        Spacer(minLength: 0)
                        if mail.hasAttachments {
                            Image(systemName: "paperclip").plimailFont(12).foregroundStyle(Color.ink2)
                                .accessibilityLabel("Pièce jointe")
                        }
                        if let date = mail.date {
                            Text(date.listLabel(timeFormat)).plimailFont(12).foregroundStyle(Color.ink2).lineLimit(1)
                                .fixedSize()
                        }
                    }
                    if let snippet = mail.snippet, !snippet.isEmpty {
                        Text(snippet).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(lines)
                            .multilineTextAlignment(.leading)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
            .overlay(alignment: .topLeading) {
                if !mail.isRead {
                    Circle().fill(Color.info).frame(width: 8, height: 8).padding(6).accessibilityLabel("Non lu")
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint(String(localized: "Ouvre ce mail dans la conversation"))
        .accessibilityIdentifier("conversationMail")
    }
}
