import PlimailKit
import SwiftUI
import UIKit

/// What the signed-in shell (the bar of Courrier / Agenda / Messagerie) shares with the screens inside it: the
/// scrolling lists tell it they were scrolled down or up, and the bar, the compose button and each screen's own
/// header follow. docs: ios-mockups/SPEC.md.
@MainActor @Observable
final class ShellChrome {
    /// Set by a list through `reportsScroll()`: true while the user reads down, false once they scroll back up.
    var scrolledDown = false
    /// Courrier's badge: the unread messages of the inboxes.
    var unread = 0
    /// The profile sheet (photo, status, Réglages, Contacts), opened by the avatar at the left of each tab's title row.
    var showingProfile = false
    /// The invitations waiting for an answer: the list of "À traiter", and the count on the agenda's bell and on its
    /// tab. One list, so the three always agree; nothing else is counted there, as nothing else waits for the user.
    var invitations: [PendingInvitation] = []
    /// Screens drawn over the bar (a message, a search, a contact): each names itself while it is up.
    private(set) var covers: Set<String> = []

    var barVisible: Bool { !scrolledDown && covers.isEmpty }

    func cover(_ key: String, _ on: Bool) {
        if on { covers.insert(key) } else { covers.remove(key) }
    }
}

private struct ShellTabActiveKey: EnvironmentKey {
    static let defaultValue = true
}

extension EnvironmentValues {
    /// False for the tabs kept alive but hidden behind the one on screen: only the visible tab drives the bar and the
    /// compose button. (A hidden tab's list that re-lays out would otherwise flip them.)
    var shellTabActive: Bool {
        get { self[ShellTabActiveKey.self] }
        set { self[ShellTabActiveKey.self] = newValue }
    }
}

extension View {
    /// Tells the shell when this scrolling list moves down or up (the bar and the header then hide or return).
    /// iOS 17 has no scroll geometry callback: the bar stays where it is there.
    @ViewBuilder func reportsScroll() -> some View {
        if #available(iOS 18.0, *) {
            modifier(ScrollReporter())
        } else {
            self
        }
    }

    /// While `on`, a screen of this tab covers the bar (a pushed message, a search).
    func coversShellBar(_ key: String, _ on: Bool) -> some View {
        modifier(BarCover(key: key, on: on))
    }

    /// Covers the bar for as long as this pushed screen is on stack. Unlike a tab's root, which stays alive under what
    /// is pushed on it, this screen really disappears when it is popped, and that is when the cover ends.
    func coversShellBarWhileShown(_ key: String) -> some View {
        modifier(ShownCover(key: key))
    }
}

private struct ShownCover: ViewModifier {
    @Environment(ShellChrome.self) private var chrome: ShellChrome?
    let key: String

    func body(content: Content) -> some View {
        content
            .onAppear { chrome?.cover(key, true) }
            .onDisappear { chrome?.cover(key, false) }
    }
}

/// A tab's root names its own cover; it is never removed from the screen while another tab shows (the tabs are only
/// made transparent), and a screen pushed on it does make it disappear: clearing the cover then would bring the bar
/// back over the screen that was just pushed. The cover follows `on`, which the root computes from its own state.
private struct BarCover: ViewModifier {
    @Environment(ShellChrome.self) private var chrome: ShellChrome?
    let key: String
    let on: Bool

    func body(content: Content) -> some View {
        content
            .onChange(of: on, initial: true) { _, now in chrome?.cover(key, now) }
    }
}

@available(iOS 18.0, *)
private struct ScrollReporter: ViewModifier {
    @Environment(ShellChrome.self) private var chrome: ShellChrome?
    @Environment(\.shellTabActive) private var tabActive
    /// Changes before this time are the list being set up or scrolled by the code (opening on 7:00, a month),
    /// not the reader: they only move the reference.
    @State private var mutedUntil = Date.distantFuture
    /// Where the last change of direction happened: a move of 24 pt from there flips the state, so a small
    /// jitter or the rubber band does not.
    @State private var anchor: CGFloat = 0
    @State private var last: CGFloat = 0
    /// Folding needs this much to scroll with the bar shown, and only less than `unfoldBelow` with it folded
    /// brings it back: the gap is more than the bar and the search capsule give back to the list.
    private static let foldFrom: CGFloat = 240
    private static let unfoldBelow: CGFloat = 40

    private struct Metrics: Equatable {
        var offset: CGFloat
        var maxOffset: CGFloat
    }

    func body(content: Content) -> some View {
        content
        .onAppear { mutedUntil = Date().addingTimeInterval(0.8) }
        .onChange(of: tabActive) { _, active in
            if active { mutedUntil = Date().addingTimeInterval(0.3) }
        }
        .onScrollGeometryChange(for: Metrics.self) { geometry in
            let top = geometry.contentOffset.y + geometry.contentInsets.top
            let travel = geometry.contentSize.height - geometry.containerSize.height + geometry.contentInsets.bottom
            return Metrics(offset: top, maxOffset: travel)
        } action: { _, now in
            guard let chrome, tabActive else {
                anchor = now.offset
                last = now.offset
                return
            }
            // Set up, or moved by the code: a jump no finger makes in one step.
            if Date() < mutedUntil || abs(now.offset - last) > 220 {
                anchor = now.offset
                last = now.offset
                if now.offset <= 8, chrome.scrolledDown { chrome.scrolledDown = false }
                return
            }
            // At the top (and while the pull to refresh stretches it) everything is shown.
            if now.offset <= 8 {
                anchor = now.offset
                last = now.offset
                if chrome.scrolledDown { chrome.scrolledDown = false }
                return
            }
            // A list barely taller than the screen does not fold the bar: hiding it grows the list's frame,
            // which shrinks the travel to nothing and bounces the offset, and the bar would come and go.
            // Two thresholds, further apart than the bar is tall, so folding it cannot unfold it again.
            if now.maxOffset < (chrome.scrolledDown ? Self.unfoldBelow : Self.foldFrom) {
                anchor = now.offset
                last = now.offset
                if chrome.scrolledDown { chrome.scrolledDown = false }
                return
            }
            // The rubber band at the bottom is not a scroll back.
            if now.offset > now.maxOffset { return }
            let down = now.offset > last
            last = now.offset
            if down != chrome.scrolledDown {
                if abs(now.offset - anchor) > 24 { chrome.scrolledDown = down; anchor = now.offset }
            } else {
                anchor = now.offset
            }
        }
    }
}

extension Color {
    /// The chosen tab's capsule: #2a2e36 on the dark bar, the `selected` token on the light one.
    static let barCapsule = Color(
        uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(hex: "#2a2e36") : UIColor.token(.selected)
        })
}

/// The docked bar of the mockups: three equal columns, icons only, the chosen one on a capsule, badges like Gmail's.
struct ShellBar: View {
    @Binding var tab: MainView.Tab
    let unread: Int
    /// The invitations waiting for an answer, as on the agenda's bell.
    let agendaPending: Int
    /// The unread messages of the chat.
    var chatUnread = 0

    static let contentHeight: CGFloat = 58

    private struct Item: Identifiable {
        let tab: MainView.Tab
        let symbol: String
        let label: String
        let badge: Int
        var id: MainView.Tab { tab }
    }

    var body: some View {
        let items = [
            Item(tab: .mail, symbol: "envelope", label: String(localized: "Courrier"), badge: unread),
            Item(tab: .agenda, symbol: "calendar", label: String(localized: "Agenda"), badge: agendaPending),
            Item(
                tab: .chat, symbol: "bubble.left.and.bubble.right", label: String(localized: "Messagerie"), badge: chatUnread),
        ]
        HStack(spacing: 0) {
            ForEach(items) { item in
                Button { tab = item.tab } label: {
                    let active = tab == item.tab
                    Image(systemName: item.symbol)
                        .font(.system(size: 24, weight: .regular))
                        .foregroundStyle(active ? Color.ink : Color.ink2)
                        .frame(width: 72, height: 40)
                        .background(active ? Color.barCapsule : Color.clear, in: Capsule())
                        .overlay(alignment: .topTrailing) {
                            if item.badge > 0 { Badge(count: item.badge).offset(x: 6, y: -2) }
                        }
                        .frame(maxWidth: .infinity, minHeight: 56)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(item.label)
                .accessibilityValue(item.badge > 0 ? "\(item.badge)" : "")
                .accessibilityAddTraits(tab == item.tab ? .isSelected : [])
                .accessibilityIdentifier("tab-\(item.tab.rawValue)")
            }
        }
        .padding(.horizontal, 8)
        .padding(.top, 2)
        .frame(height: Self.contentHeight)
        .background(Color.surfaceRaised.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { RowDivider() }
    }

    private struct Badge: View {
        let count: Int

        var body: some View {
            Text(count > 99 ? "99+" : "\(count)")
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(Color.onAccent)
                .padding(.horizontal, 6)
                .frame(minWidth: 20, minHeight: 20)
                .background(Color.info, in: Capsule())
                .overlay(Capsule().stroke(Color.surfaceRaised, lineWidth: 2))
                .fixedSize()
        }
    }
}
