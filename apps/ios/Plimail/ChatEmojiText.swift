import PlimailKit
import SwiftUI
import UIKit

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

/// The emojis of a message drawn one by one, each in a box that never changes size (the web's `BigEmoji`): 48 pt in a 56 pt
/// box up to three, 32 pt in a 40 pt box up to ten. They move only when the message arrives live, when one is touched,
/// and (the small pop only) when a reaction is added. An emoji plays the instance's animated file (twice, then the still
/// emoji is back) when there is one, else the small native pop. Reduce Motion and Low Power Mode: nothing moves. VoiceOver
/// reads the same text as before.
private struct ChatEmojiText: View {
    let message: ChatMessage
    let size: EmojiOnlySize
    @Environment(MailStore.self) private var store
    @State private var arrival = 0
    @State private var reacted = 0

    private var reactionTotal: Int { message.reactions.reduce(0) { $0 + $1.count } }

    var body: some View {
        let glyphs = EmojiOnly.glyphs(message.shownText)
        EmojiFlow(spacing: 4) {
            ForEach(Array(glyphs.enumerated()), id: \.offset) { _, glyph in
                EmojiGlyph(glyph: glyph, size: size, arrival: arrival, reacted: reacted)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(message.shownText)
        .onChange(of: reactionTotal) { old, new in if new > old { reacted += 1 } }
        .onAppear {
            if store.chat.takeLiveArrival(message.id) { arrival += 1 }
        }
    }
}

/// One emoji: its box, the animated file or the still emoji with its pop.
private struct EmojiGlyph: View {
    let glyph: String
    let size: EmojiOnlySize
    /// Counters the message raises: a live arrival (plays the file or the pop), a reaction (the pop only, as before).
    let arrival: Int
    let reacted: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = 0
    @State private var arriving = false
    @State private var run: Run?
    @State private var loading: Task<Void, Never>?
    @State private var turns = 0

    private struct Run {
        var n: Int
        var frames: [UIImage]
        var turn: TimeInterval
    }

    private var box: CGFloat { CGFloat(EmojiAnimation.boxSize(size)) }
    private var points: CGFloat { CGFloat(EmojiAnimation.fontSize(size)) }

    var body: some View {
        // Plain values, read before the builders below: the closures hold no view state.
        let start: Double = arriving ? 0.4 : 1.25
        let tilt: Double = arriving ? 0 : -8
        let attack: TimeInterval = arriving ? 0.01 : 0.12
        let settle: TimeInterval = arriving ? 0.45 : 0.35
        ZStack {
            if let run {
                EmojiFramesView(frames: run.frames, turn: run.turn)
                    .id(run.n)
                    .frame(width: box, height: box)
            } else {
                Text(glyph)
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
            }
        }
        .frame(width: box, height: box)
        .contentShape(Rectangle())
        .onTapGesture { play(arrival: false) }
        .onChange(of: arrival) { _, _ in play(arrival: true) }
        .onChange(of: reacted) { _, _ in pop(arrival: false) }
        // Off screen: nothing keeps loading or playing.
        .onDisappear {
            loading?.cancel()
            loading = nil
            run = nil
        }
    }

    private var mayMove: Bool {
        EmojiAnimation.mayPlay(reduceMotion: reduceMotion, lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled)
    }

    private func pop(arrival: Bool) {
        guard mayMove else { return }
        arriving = arrival
        pulse += 1
    }

    /// Plays the instance's file when it has one for this emoji, else the small pop. A touch while it loads or plays is
    /// ignored (the web starts again; here the picture is not stacked).
    private func play(arrival: Bool) {
        guard mayMove, loading == nil, run == nil else { return }
        loading = Task {
            let found = await EmojiAnimationCenter.shared.frames(for: glyph)
            guard !Task.isCancelled else { return }
            loading = nil
            guard let found else {
                pop(arrival: arrival)
                return
            }
            turns += 1
            let n = turns
            run = Run(n: n, frames: found.frames, turn: found.turn)
            let total = found.turn * Double(EmojiAnimation.turns) + Double(EmojiAnimation.settleMilliseconds) / 1000
            try? await Task.sleep(for: .seconds(total))
            if !Task.isCancelled, run?.n == n { run = nil }
        }
    }
}

/// Lays the emojis out in rows that wrap, left to right.
private struct EmojiFlow: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews: subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let laid = arrange(width: bounds.width, subviews: subviews)
        for (index, origin) in laid.origins.enumerated() {
            subviews[index].place(at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: .unspecified)
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> (size: CGSize, origins: [CGPoint]) {
        var origins: [CGPoint] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            origins.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return (CGSize(width: widest, height: y + rowHeight), origins)
    }
}

private struct EmojiPop: Sendable {
    var scale: Double = 1
    var angle: Double = 0
}
