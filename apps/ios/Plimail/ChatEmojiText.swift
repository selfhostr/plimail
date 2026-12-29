import PlimailKit
import SwiftUI

/// The text of a chat message. One made only of emojis is drawn bigger: 1 to 3 very large, 4 to 10 large.
struct ChatMessageText: View {
    let message: ChatMessage

    var body: some View {
        Text(message.shownText).plimailFont(size)
    }

    private var size: CGFloat {
        switch EmojiOnlySize.of(message.shownText) {
        case .veryLarge?: 48
        case .large?: 32
        case nil: 16
        }
    }
}
