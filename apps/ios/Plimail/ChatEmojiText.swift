import PlimailKit
import SwiftUI

/// The text of a chat message. A message made only of emojis (1 to 3 very large, 4 to 10 large) is drawn bigger, with
/// small native animations on arrival (live messages only), on a touch and when a reaction is added. Reduce Motion
/// keeps the size and drops every animation. The bubble around it is the ordinary one, so it never jumps when a
/// message is edited into or out of this form; VoiceOver reads the same text.
struct ChatMessageText: View {
    let message: ChatMessage
    /// False for the body of a post (only replies and ordinary messages are drawn big).
    var allowsBig = true

    var body: some View {
        if allowsBig, let size = EmojiOnlySize.of(message.shownText) {
            ChatEmojiText(message: message, size: size)
        } else {
            Text(message.shownText).plimailFont(16)
        }
    }
}

private struct ChatEmojiText: View {
    let message: ChatMessage
    let size: EmojiOnlySize
    @Environment(MailStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = 0
    @State private var arriving = false

    private var points: CGFloat { size == .veryLarge ? 52 : 34 }
    private var reactionTotal: Int { message.reactions.reduce(0) { $0 + $1.count } }

    var body: some View {
        // Plain values, read before the builders below: the closures hold no view state.
        let start: Double = arriving ? 0.4 : 1.25
        let tilt: Double = arriving ? 0 : -8
        let attack: TimeInterval = arriving ? 0.01 : 0.12
        let settle: TimeInterval = arriving ? 0.45 : 0.35
        Text(message.shownText)
            .plimailFont(points)
            .keyframeAnimator(initialValue: EmojiPop(), trigger: pulse) { content, pop in
                content
                    .scaleEffect(CGFloat(pop.scale))
                    .rotationEffect(Angle.degrees(pop.angle))
            } keyframes: { _ in
                KeyframeTrack(\EmojiPop.scale) {
                    CubicKeyframe(start, duration: attack)
                    SpringKeyframe(1.0, duration: settle, spring: Spring.bouncy)
                }
                KeyframeTrack(\EmojiPop.angle) {
                    CubicKeyframe(tilt, duration: 0.12)
                    SpringKeyframe(0.0, duration: 0.35, spring: Spring.bouncy)
                }
            }
            .contentShape(Rectangle())
            .onTapGesture { play(arrival: false) }
            .onChange(of: reactionTotal) { old, new in if new > old { play(arrival: false) } }
            .onAppear {
                if store.chat.takeLiveArrival(message.id) { play(arrival: true) }
            }
    }

    private func play(arrival: Bool) {
        guard !reduceMotion else { return }
        arriving = arrival
        pulse += 1
    }
}

private struct EmojiPop: Sendable {
    var scale: Double = 1
    var angle: Double = 0
}
