import PlimailKit
import PlimailPush
import SwiftUI
import UIKit

/// The signed-in app: Courrier, Agenda and Messagerie under the docked bar of the mockups (`ShellBar`), the composer
/// that any screen can open, and the toast. The avatar at the left of every title row opens the profile sheet: Réglages and Contacts are there.
struct MainView: View {
    enum Tab: String, Hashable {
        case mail, agenda, chat
    }

    private let user: User
    @State private var store: MailStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var assistant = AIAvailability.shared
    @State private var chrome = ShellChrome()
    @Environment(AppModel.self) private var model
    @State private var tab = Self.startTab()
    /// The tabs opened so far: each is built on its first visit and kept, with its place in the list.
    @State private var visited: Set<Tab> = [Self.startTab()]
    @Environment(\.scenePhase) private var scenePhase
    /// The call, if any: its bar over the tabs and its screen over everything.
    private let call = CallCenter.shared
    @Bindable private var shares = ShareInbox.shared

    init(client: PlimailClient, user: User, sample: SampleData? = nil, opening: MailCache.Opening? = nil) {
        self.user = user
        _store = State(initialValue: MailStore(client: client, user: user, sample: sample, opening: opening))
    }

    /// The tab on screen decides alone.
    private var showsBar: Bool { chrome.page(tab).showsBar }

    /// The tabs with the bars over them. Apart from `body`, whose chain of modifiers was too long for the compiler to
    /// type-check (« unable to type-check this expression in reasonable time ») once the share hooks joined it.
    private var tabs: some View {
        // One under the other, not a safe area inset over the tabs: a navigation stack does not follow an inset that comes once it
        // is there (a call that starts), and its header, the back button of a mail with it, stayed under the call's bar.
        VStack(spacing: 0) {
            // The call on every screen of the app: where it is, the microphone, the way back and the way out.
            CallBar()
            // What was shared from another app and is on its way, or could not go.
            ShareBar()
            // A mail that may have left, to open again.
            DoubtBar()
            // An event being moved that is in no calendar, or did not move.
            MovesBar()
            ZStack {
                page(.mail) { InboxView(opening: store.opening) }
                page(.agenda) { AgendaView() }
                page(.chat) { ChatView() }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        // Over the tabs, at the bottom of the screen whatever the keyboard does (it would lift the bar, then drop it).
        .overlay {
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                if showsBar {
                    ShellBar(
                        tab: $tab, unread: chrome.unread, agendaPending: chrome.invitations.count,
                        chatUnread: store.chat.totalUnread)
                        .tracesBar()
                        .transition(.move(edge: .bottom))
                }
            }
            .ignoresSafeArea(.keyboard, edges: .bottom)
            .animation(.easeInOut(duration: 0.22), value: showsBar)
        }
        .tracesBarState(showsBar)
        .showsBarTrace()
        .environment(chrome)
        .tint(Color.ink)
    }

    /// The tabs with the background work that follows the app and the server.
    private var wired: some View {
        tabs
        .task(id: store.revision) { await refreshBadges() }
        // Once the first screen has drawn: the agenda then opens on what the phone kept.
        .task(priority: .utility) { _ = await store.restoreAgenda() }
        // The app icon adds the chat's unread count (the tab's) to the mail's.
        .task {
            guard store.sample == nil else { return }
            let chat = store.chat
            PushCenter.shared.chatUnread = { chat.knownUnread }
            await PushCenter.shared.refreshBadge()
        }
        .onChange(of: store.chat.knownUnread) { _, _ in
            guard store.sample == nil else { return }
            Task { await PushCenter.shared.refreshBadge() }
        }
        // The chat's unread count shows on its tab before the tab is opened.
        .task(id: scenePhase) {
            guard scenePhase == .active, store.sample == nil, tab != .chat else { return }
            // The count of `chat.me` is enough for the badge; the list is read when the tab opens.
            await store.chat.refreshBadge()
        }
        // The server's live updates while the app is on screen: a delete or a read on the computer shows here too.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await store.followServer { [model] in await model.checkRefusedSession() }
        }
        // The server is told whether the app is in front and what the user touches (specs/ws.md#activity).
        .onChange(of: scenePhase, initial: true) { _, phase in store.activity.set(visible: phase == .active) }
        .background { ActivityTouches(activity: store.activity).frame(width: 0, height: 0) }
        .onChange(of: tab) { before, next in
            UserDefaults.standard.set(next.rawValue, forKey: "startTab")
            visited.insert(next)
            // The tab that leaves is kept alive with its field: the keyboard would stay over the next one, where nothing closes it.
            Keyboard.close()
            chrome.page(before).scrolledDown = false
            chrome.page(next).scrolledDown = false
        }
        // The app opened on the kept name: the server's follows.
        .onChange(of: user.displayName) { _, name in store.setDisplayName(name) }
        .environment(store)
        .environment(\.timeFormat, store.preferences.timeFormat)
    }

    /// What waits for the composer or for the app to be unlocked: links, kept messages, shares.
    private var routed: some View {
        wired
        // A mailto: link opens the composer once the app is unlocked and no other draft is open (never replacing one).
        .onChange(of: MailtoRoute.shared.pending, initial: true) { deliverMailto() }
        .onChange(of: model.locked) { deliverMailto() }
        .onChange(of: store.compose == nil) { deliverMailto() }
        // What was being written when the app ended, once it is unlocked: nothing of it is read before.
        .onChange(of: model.locked, initial: true) { _, locked in
            if !locked { Task { await store.bringBackKept() } }
        }
        // The events being moved when the app ended, once it is unlocked and at each return.
        .onAppear { followMoves() }
        .onChange(of: model.locked, initial: true) { _, locked in
            if !locked { Task { await model.resumeMoves() } }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            // The lock of a return is put on in the same moment (AppModel.didReturn).
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            await model.resumeMoves()
        }
        .sheet(item: $store.reopenedMove) { reopened in
            NewEventSheet(calendars: reopened.calendars, day: reopened.move.content.start, kept: reopened.move) { _ in store.agendaChanged() }
                .environment(store)
                .environment(\.timeFormat, store.preferences.timeFormat)
        }
        .onAppear { model.finishPending = { [weak store] in await store?.finishPending() } }
        // What other apps shared: sent, or opened in the composer, once the app is in front and unlocked.
        .task(id: scenePhase) { await followShares() }
        .onChange(of: model.locked) { ShareInbox.shared.pump() }
        .onChange(of: store.compose == nil) { ShareInbox.shared.sheetClosed() }
        .onChange(of: chrome.showingProfile) { ShareInbox.shared.sheetClosed() }
        .onChange(of: model.lockSettings) { Task { await ShareInbox.shared.feed() } }
        .sheet(item: $shares.choosing) { job in ShareChoiceSheet(job: job).environment(store) }
    }

    var body: some View {
        routed
        #if DEBUG
        // `-openAssistant`: the conversation with the assistant, which no button leads to for now.
        .sheet(isPresented: .constant(ProcessInfo.processInfo.arguments.contains("-openAssistant"))) {
            AssistantSheet().environment(store)
        }
        .task { UITestLinks.start() }
        #endif
        .task {
            // UI tests: `-mailtoURLWhenSignedIn <url>` is a link received while the app is in use.
            let arguments = ProcessInfo.processInfo.arguments
            guard let index = arguments.firstIndex(of: "-mailtoURLWhenSignedIn"), index + 1 < arguments.count,
                let url = URL(string: arguments[index + 1])
            else { return }
            try? await Task.sleep(for: .seconds(1.5))
            MailtoRoute.handle(url)
        }
        .sheet(isPresented: $chrome.showingProfile) {
            ProfileSheet(fromChat: tab == .chat)
                .environment(store)
                .environment(chrome)
                .environment(\.timeFormat, store.preferences.timeFormat)
        }
        .fullScreenCover(isPresented: Binding(get: { call.showsScreen }, set: { call.showsScreen = $0 })) {
            CallScreen().environment(store)
        }
        .sheet(item: $store.compose) { request in
            ComposeView(
                draft: request.draft, files: request.files, missed: request.missed, reopened: request.reopened, failure: request.failure,
                sendKey: request.sendKey ?? SendKey(), keptId: request.keptId, typed: request.typed)
                .environment(store)
                .environment(\.timeFormat, store.preferences.timeFormat)
        }
        .overlay(alignment: .bottom) {
            if let toast = store.toast {
                ToastView(
                    toast: toast, undo: { store.undoToast() }, dismiss: { store.dismissToast() },
                    seconds: MailStore.undoSeconds)
                    // Above the bar while it is shown, never over it.
                    .padding(.bottom, showsBar ? ShellBar.contentHeight + 8 : 8)
                    .transition(reduceMotion ? .opacity : .offset(y: 24).combined(with: .opacity))
                    .id(toast.id)
            }
        }
        .animation(.easeInOut(duration: 0.3), value: store.toast?.id)
        // A light tap for an action that can be undone, the error pattern for a failure, nothing for a notice, nor for a
        // toast that comes back from under another one.
        .sensoryFeedback(trigger: store.toast.map(ToastFeel.init)) { _, feel in
            guard let feel, !feel.isBack else { return nil }
            if feel.isError { return SensoryFeedback.error }
            return feel.canUndo ? SensoryFeedback.impact(weight: .light) : nil
        }
        // VoiceOver reads the toast as it appears: it is out of the way of the screen being read.
        .onChange(of: store.toast?.id) {
            guard let toast = store.toast, !toast.isBack else { return }
            UIAccessibility.post(notification: .announcement, argument: toast.text)
        }
        // A tapped notification opens its message in the mail tab (InboxView).
        .onChange(of: PushCenter.shared.opening, initial: true) { _, link in
            if link != nil { tab = .mail }
        }
        // A tapped reminder opens its event in the agenda (AgendaView).
        .onChange(of: ReminderCenter.shared.opening, initial: true) { _, link in
            if link != nil { tab = .agenda }
        }
        // A tapped chat notification opens its conversation in the Messagerie tab (ChatView).
        .onChange(of: ChatLinkCenter.shared.opening, initial: true) { _, id in
            guard id != nil else { return }
            // The conversation opens in the same moment: without this the bar would flash before it.
            chrome.page(.chat).cover(true)
            tab = .chat
        }
        // The reminders of the coming days, scheduled on the phone whenever the app comes back.
        .task(id: scenePhase) {
            guard scenePhase == .active, store.sample == nil else { return }
            ReminderCenter.shared.refresh(client: store.client, format: store.preferences.timeFormat)
        }
        // A tapped widget opens its tab.
        .onChange(of: WidgetRoute.shared.tab, initial: true) { _, requested in
            guard let requested else { return }
            tab = requested
            WidgetRoute.shared.tab = nil
        }
        // Once the list has drawn: the first message opened then does not wait for WebKit to start.
        .task { await assistant.refresh(client: store.client) }
        .task {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            BodyWebViews.warmUp()
        }
        // Around the sheets above too: a screen of a tab that is still closing when the composer opens is rebuilt with what it
        // finds here, and ends the app when the store is missing.
        .environment(store)
    }

    /// One tab's screen, kept alive (its list, its place in it) while another tab is shown.
    @ViewBuilder private func page<Content: View>(_ which: Tab, @ViewBuilder _ content: () -> Content) -> some View {
        if visited.contains(which) {
            content()
                .environment(chrome.page(which))
                .environment(\.shellTabActive, tab == which)
                // Never wider than the screen: the tabs lie one over the other, and the widest would push the others off it.
                .frame(minWidth: 0, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
                .opacity(tab == which ? 1 : 0)
                .allowsHitTesting(tab == which)
                .accessibilityHidden(tab != which)
                // In front of the others: on iOS 26 VoiceOver still finds the lists of a hidden tab, and touched them in
                // place of the screen under them.
                .zIndex(tab == which ? 1 : 0)
        }
    }

    private func followMoves() {
        guard let moves = store.moves else { return }
        model.moves = moves
        moves.wake = { [weak model] in Task { await model?.resumeMoves() } }
        moves.say = { [weak store] said in
            store?.sayOfMove(said)
            guard case .made = said, let store else { return }
            ReminderCenter.shared.refresh(client: store.client, format: store.preferences.timeFormat, force: true)
        }
    }

    private func deliverMailto() {
        let route = MailtoRoute.shared
        guard let draft = route.pending, !model.locked, store.compose == nil else { return }
        route.pending = nil
        if chrome.showingProfile {
            // A sheet cannot be shown over a sheet: the profile goes first.
            chrome.showingProfile = false
            Task {
                try? await Task.sleep(for: .milliseconds(500))
                if store.compose == nil { store.write(draft) } else if store.client.hasCredential { route.pending = draft }
            }
        } else {
            store.write(draft)
        }
    }

    private func followShares() async {
        guard store.sample == nil else { return }
        let shares = ShareInbox.shared
        shares.start(store: store, model: model)
        switch scenePhase {
        case .active:
            let chrome = self.chrome
            let call = self.call
            shares.isCovered = { chrome.showingProfile || call.showsScreen }
            // The lock of a return is put on in the same moment (AppModel.didReturn): nothing opens before it.
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            shares.wake()
            await shares.feed()
        case .background:
            // The conversations read while the app was in front, in their latest order.
            if store.chat.phase == .ready { await shares.feed() }
        default: break
        }
    }

    /// The tab the app was left on; the mail when an older build kept one that is gone (Réglages, Tâches).
    private static func startTab() -> Tab {
        Tab(rawValue: UserDefaults.standard.string(forKey: "startTab") ?? "") ?? .mail
    }

    /// The badges of the bar: the unread messages of the inboxes, the invitations waiting for an answer.
    private func refreshBadges() async {
        let store = self.store
        guard scenePhase == .active || store.sample != nil else { return }
        if let sample = store.sample {
            chrome.unread = sample.mailboxes.values.flatMap { $0 }.filter { $0.role == .inbox }.map { $0.unreadCount ?? 0 }.reduce(0, +)
            return
        }
        // After the list's own first reads: the badges can wait.
        do { try await Task.sleep(for: .seconds(2)) } catch { return }
        if store.accounts.isEmpty { try? await store.loadAccounts() }
        var total = 0
        var read = false
        for account in store.accounts {
            guard let boxes = try? await store.mailboxes(accountId: account.id) else { continue }
            read = true
            total += boxes.first { $0.role == .inbox }?.unreadCount ?? 0
        }
        if read { chrome.unread = total }
        if let invitations = try? await store.client.pendingInvitations() {
            chrome.invitations = invitations
        }
    }

    private struct ToastFeel: Equatable {
        let id: UUID
        let isError: Bool
        let canUndo: Bool
        let isBack: Bool

        init(_ toast: MailStore.Toast) {
            id = toast.id
            isError = toast.isError
            canUndo = toast.canUndo
            isBack = toast.isBack
        }
    }
}

#Preview("Onglets") {
    let sample = SampleData.preview
    MainView(
        client: PlimailClient(serverURL: URL(string: "https://mail.example.org")!, store: InMemoryCredentialStore()),
        user: sample.user, sample: sample
    )
    .previewEnvironment()
}

/// Tells `LiveActivity` that the user touches the screen, without taking a touch from anyone: a recognizer on the window
/// that never recognizes anything and does not hold the touches back.
private struct ActivityTouches: UIViewRepresentable {
    let activity: LiveActivity

    func makeUIView(context: Context) -> Probe { Probe(activity: activity) }
    func updateUIView(_ view: Probe, context: Context) {}

    final class Probe: UIView {
        let activity: LiveActivity
        private var watcher: Watcher?

        init(activity: LiveActivity) {
            self.activity = activity
            super.init(frame: .zero)
            isUserInteractionEnabled = false
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

        override func didMoveToWindow() {
            if let watcher { watcher.view?.removeGestureRecognizer(watcher) }
            watcher = nil
            guard let window else { return }
            let next = Watcher(activity: activity)
            window.addGestureRecognizer(next)
            watcher = next
        }
    }

    private final class Watcher: UIGestureRecognizer {
        let activity: LiveActivity

        init(activity: LiveActivity) {
            self.activity = activity
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { activity.interact() }
        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { activity.interact() }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
    }
}
