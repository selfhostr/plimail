import PlimailKit
import SwiftUI
import UIKit

/// The card of a link, in the bubble of its message and under its text (specs/api/chat.md#link-previews). What the page says
/// is plain text; the picture is loaded from this instance with the session, through the chat's own loader and cache. The
/// decisions (which card, which layout, who may remove it) are PlimailKit's (`ChatLinkPreview`, `ChatLinkPreviewLayout`).
struct LinkPreviewCard: View {
    let preview: ChatLinkPreview
    /// On the ground of the user's own messages.
    var isMine = false
    /// Set for the author of the message: a long press offers « Retirer l'aperçu ».
    var remove: (() -> Void)?
    @Environment(\.openURL) private var openURL
    /// A picture that does not load leaves the card as if it had none.
    @State private var imageFailed = false

    var body: some View {
        let layout = ChatLinkPreviewLayout.make(preview, imageFailed: imageFailed)
        Group {
            switch layout {
            case .textOnly:
                VStack(spacing: 0) {
                    line
                    text.padding(Self.inside)
                }
            case .large(let aspect, let video):
                VStack(alignment: .leading, spacing: 0) {
                    // The room is the picture's own ratio: the list does not move when it loads.
                    Color.clear.aspectRatio(aspect, contentMode: .fit)
                        .overlay { PreviewPicture(path: preview.image?.src ?? "", failed: $imageFailed) }
                        .overlay {
                            if video {
                                Image(systemName: "play.fill")
                                    .font(.system(size: 20, weight: .bold))
                                    .foregroundStyle(.white)
                                    .frame(width: 48, height: 48)
                                    .background(Color.black.opacity(0.55), in: Circle())
                                    .accessibilityHidden(true)
                            }
                        }
                        .clipped()
                    text.padding(Self.inside)
                }
            case .thumbnail:
                VStack(spacing: 0) {
                    line
                    HStack(alignment: .top, spacing: 10) {
                        text
                        PreviewPicture(path: preview.image?.src ?? "", failed: $imageFailed)
                            .frame(width: ChatLinkPreviewLayout.thumbnailSide, height: ChatLinkPreviewLayout.thumbnailSide)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                    .padding(Self.inside)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture { if let url = preview.link { openURL(url) } }
        .themedContextMenu(isEnabled: remove != nil) {
            [
                MenuSection([
                    MenuAction(
                        title: preview.removeLabel, symbol: "xmark.circle", role: .destructive, identifier: "removePreview"
                    ) { remove?() }
                ])
            ]
        }
        // One element for a screen reader: the site and the title.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(preview.spoken)
        .accessibilityAddTraits(.isLink)
        .accessibilityIdentifier("linkPreview-\(preview.id)")
    }

    /// The text's own margins in the bubble.
    private static let inside = EdgeInsets(top: 9, leading: 14, bottom: 11, trailing: 14)

    private var ink: Color { isMine ? Color.onPrimary : Color.ink }

    /// Between the text of the message and a card that no picture sets apart.
    private var line: some View { Rectangle().fill(ink.opacity(0.14)).frame(height: 1) }

    private var text: some View {
        VStack(alignment: .leading, spacing: 2) {
            // A long name gives way at its start: the real host, at the end, always shows.
            Text(verbatim: preview.place).plimailFont(12).foregroundStyle(ink.opacity(0.72)).lineLimit(1)
                .truncationMode(.head)
            Text(verbatim: preview.title).plimailFont(15, weight: .semibold).foregroundStyle(ink).lineLimit(2)
            if let description = preview.description {
                Text(verbatim: description).plimailFont(13).foregroundStyle(ink.opacity(0.78)).lineLimit(3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The card's picture, a grey ground until it is there; `failed` is set when the server cannot give it.
private struct PreviewPicture: View {
    let path: String
    @Binding var failed: Bool
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Color.surface2
            if let image {
                Image(uiImage: image.images?.first ?? image).resizable().scaledToFill()
            }
        }
        .clipped()
        .accessibilityHidden(true)
        .task(id: path) {
            image = ChatMedia.shared.cached(path)
            if image == nil {
                image = await ChatMedia.shared.image(path)
                if image == nil, !Task.isCancelled { failed = true }
            }
        }
    }
}
