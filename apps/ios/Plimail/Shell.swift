import PlimailKit
import SwiftUI
import UIKit

/// One tab as the bar sees it, or a screen with a list of its own (Contacts): the scrolling list tells it that it was
/// scrolled down or up, and the bar, the compose button and the screen's own header follow. Each tab has its own, so
/// that what is open or scrolled in one never takes the bar from another. docs: ios-mockups/SPEC.md.
@MainActor @Observable
final class ShellPage {
    /// Set by a list through `reportsScroll()`: true while the user reads down, false once they scroll back up.
    var scrolledDown = false
    /// A screen is over the tab's root (a message, a conversation, a search). It follows the root's own navigation
    /// state (`coversShellBar`): a screen that came or left without a word cannot leave it wrong.
    private(set) var covered = false

    /// False for a screen that only borrows the scrolling of its list (Contacts): there is no bar under it.
    private let hasBar: Bool

    var showsBar: Bool { hasBar && !scrolledDown && !covered }

    init(hasBar: Bool = true) { self.hasBar = hasBar }

    func cover(_ on: Bool) {
        guard covered != on else { return }
        covered = on
        // The bar and the header are back when the screen goes, wherever the list was left.
        scrolledDown = false
    }
}

/// What the signed-in shell (the bar of Courrier / Agenda / Messagerie) shares with the screens inside it.
@MainActor @Observable
final class ShellChrome {
    private let mail = ShellPage()
    private let agenda = ShellPage()
    private let chat = ShellPage()
    /// Courrier's badge: the unread messages of the inboxes.
    var unread = 0
    /// The profile sheet (photo, status, Réglages, Contacts), opened by the avatar at the left of each tab's title row.
    var showingProfile = false
    /// The invitations waiting for an answer: the list of "À traiter", and the count on the agenda's bell and on its
    /// tab. One list, so the three always agree; nothing else is counted there, as nothing else waits for the user.
    var invitations: [PendingInvitation] = []

    func page(_ tab: MainView.Tab) -> ShellPage {
        switch tab {
        case .mail: mail
        case .agenda: agenda
        case .chat: chat
        }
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

    /// On a tab's root: while `on`, a screen of this tab covers the bar (a pushed message, a search). `on` comes from
    /// the root's own navigation state, never from the appearing and disappearing of the screens: these do not always
    /// come in pairs, nor in order when one screen takes the place of another.
    func coversShellBar(_ on: Bool) -> some View {
        modifier(BarCover(on: on))
    }
}

private struct BarCover: ViewModifier {
    @Environment(ShellPage.self) private var page: ShellPage?
    let on: Bool

    func body(content: Content) -> some View {
        content
            // Not `initial`: a root starts with nothing over it, and saying so would undo what a tapped notification
            // has just announced (MainView).
            .onChange(of: on) { _, now in page?.cover(now) }
    }
}

@available(iOS 18.0, *)
private struct ScrollReporter: ViewModifier {
    @Environment(ShellPage.self) private var page: ShellPage?
    @Environment(\.shellTabActive) private var tabActive
    /// This list folded the bar: it gives it back if it goes (an empty tab, another view of the agenda).
    @State private var folded = false
    /// Changes before this time are the list being set up or scrolled by the code (opening on 7:00, a month),
    /// not the reader: they only move the reference.
    @State private var mutedUntil = Date.distantFuture
    /// Where the last change of direction happened: a move of 24 pt from there flips the state, so a small
    /// jitter or the rubber band does not.
    @State private var anchor: CGFloat = 0
    @State private var last: CGFloat = 0
    /// Folding needs this much to scroll with the bar shown, and only less than `unfoldBelow` with it folded
    /// brings it back: the gap is more than the bar and Courrier's header (about 270 pt) give back to the list.
    /// The header grows with the text size.
    @ScaledMetric private var foldFrom: CGFloat = 340
    private static let unfoldBelow: CGFloat = 40

    private struct Metrics: Equatable {
        var offset: CGFloat
        var maxOffset: CGFloat
        /// The height the list has on screen: it grows when the bar and the header fold.
        var viewport: CGFloat
    }

    func body(content: Content) -> some View {
        content
        .onAppear { mutedUntil = Date().addingTimeInterval(0.8) }
        .onChange(of: page?.covered) { _, covered in
            if covered == false { mutedUntil = Date().addingTimeInterval(0.3) }
        }
        .onChange(of: page?.scrolledDown) { _, down in if down != true { folded = false } }
        .onDisappear {
            if folded { page?.scrolledDown = false }
            folded = false
        }
        .onChange(of: tabActive) { _, active in
            if active { mutedUntil = Date().addingTimeInterval(0.3) }
        }
        .onScrollGeometryChange(for: Metrics.self) { geometry in
            let top = geometry.contentOffset.y + geometry.contentInsets.top
            let travel = geometry.contentSize.height - geometry.containerSize.height + geometry.contentInsets.bottom
            let viewport = geometry.containerSize.height - geometry.contentInsets.top - geometry.contentInsets.bottom
            return Metrics(offset: top, maxOffset: travel, viewport: viewport)
        } action: { before, now in
            guard let page, tabActive, !page.covered else {
                anchor = now.offset
                last = now.offset
                return
            }
            // Set up, or moved by the code: a jump no finger makes in one step.
            if Date() < mutedUntil || abs(now.offset - last) > 220 {
                anchor = now.offset
                last = now.offset
                if now.offset <= 8, page.scrolledDown { page.scrolledDown = false }
                return
            }
            // At the top (and while the pull to refresh stretches it) everything is shown.
            if now.offset <= 8 {
                anchor = now.offset
                last = now.offset
                if page.scrolledDown { page.scrolledDown = false }
                return
            }
            // A list barely taller than the screen does not fold the bar: hiding it grows the list's frame,
            // which shrinks the travel to nothing and bounces the offset, and the bar would come and go.
            // Two thresholds, further apart than the bar is tall, so folding it cannot unfold it again.
            if now.maxOffset < (page.scrolledDown ? Self.unfoldBelow : max(foldFrom, 340)) {
                anchor = now.offset
                last = now.offset
                if page.scrolledDown { page.scrolledDown = false }
                return
            }
            // The bar and the header folding or coming back resize the list, which near its end moves what it shows:
            // that is not the reader scrolling back.
            if now.viewport != before.viewport {
                anchor = now.offset
                last = now.offset
                return
            }
            // Nor is the rubber band at the bottom, or what it settles on.
            if now.offset >= now.maxOffset - 1 {
                anchor = now.offset
                last = now.offset
                return
            }
            let down = now.offset > last
            last = now.offset
            if down != page.scrolledDown {
                if abs(now.offset - anchor) > 24 {
                    page.scrolledDown = down
                    folded = down
                    anchor = now.offset
                }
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
