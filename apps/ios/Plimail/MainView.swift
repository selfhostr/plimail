import PlimailKit
import PlimailPush
import SwiftUI
import UIKit

/// The signed-in app: the tab bar of the mockups (Courrier, Agenda, Contacts, Réglages), the composer that any
/// screen can open, and the toast.
struct MainView: View {
    enum Tab: String, Hashable {
        case mail, agenda, tasks, contacts, assistant, settings
    }

    @State private var store: MailStore
    @State private var assistant = AIAvailability.shared
    @State private var tab = Self.startTab()
    /// Réglages › Tâches on the web (`tasksEnabled`, off by default); the last answer is kept so the tab does not
    /// jump in when the server answers.
    @State private var tasksOn = UserDefaults.standard.bool(forKey: "tasksEnabled")
    @Environment(\.scenePhase) private var scenePhase

    init(client: PlimailClient, user: User, sample: SampleData? = nil) {
        _store = State(initialValue: MailStore(client: client, user: user, sample: sample))
        Self.styleTabBar()
    }

    var body: some View {
        TabView(selection: $tab) {
            InboxView()
                .tabItem { Label("Courrier", systemImage: "envelope") }
                .tag(Tab.mail)
            AgendaView()
                .tabItem { Label("Agenda", systemImage: "calendar") }
                .tag(Tab.agenda)
            if tasksOn {
                TasksView(store: store)
                    .tabItem { Label("Tâches", systemImage: "checklist") }
                    .tag(Tab.tasks)
            }
            ContactsView()
                .tabItem { Label("Contacts", systemImage: "person.2") }
                .tag(Tab.contacts)
            if assistant.ready {
                AIView()
                    .tabItem { Label("Assistant", systemImage: "sparkles") }
                    .tag(Tab.assistant)
            }
            SettingsView()
                .tabItem { Label("Réglages", systemImage: "gearshape") }
                .tag(Tab.settings)
        }
        .tint(Color.ink)
        .task(id: scenePhase) { await refreshTasksOn() }
        // The server's live updates while the app is on screen: a delete or a read on the computer shows here too.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await store.followServer()
        }
        .onChange(of: tab) { _, next in UserDefaults.standard.set(next.rawValue, forKey: "startTab") }
        .environment(store)
        .environment(\.timeFormat, store.preferences.timeFormat)
        .sheet(item: $store.compose) { request in
            ComposeView(draft: request.draft, files: request.files)
                .environment(store)
                .environment(\.timeFormat, store.preferences.timeFormat)
        }
        .overlay(alignment: .bottom) {
            if let toast = store.toast {
                ToastView(toast: toast) { store.undoToast() }
                    // Above the tab bar (the floating one of iOS 26 stands about 62 pt high), never over it.
                    .padding(.bottom, 76)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .id(toast.id)
            }
        }
        .animation(.easeOut(duration: 0.2), value: store.toast?.id)
        // A light tap for an action that can be undone, the error pattern for a failure, nothing for a notice.
        .sensoryFeedback(trigger: store.toast.map(ToastFeel.init)) { _, feel in
            guard let feel else { return nil }
            if feel.isError { return SensoryFeedback.error }
            return feel.canUndo ? SensoryFeedback.impact(weight: .light) : nil
        }
        // VoiceOver reads the toast as it appears: it is out of the way of the screen being read.
        .onChange(of: store.toast?.id) {
            if let text = store.toast?.text { UIAccessibility.post(notification: .announcement, argument: text) }
        }
        // A tapped notification opens its message in the mail tab (InboxView).
        .onChange(of: PushCenter.shared.opening, initial: true) { _, link in
            if link != nil { tab = .mail }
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
    }

    /// The tab the app was left on; the tasks tab only while tasks are on.
    private static func startTab() -> Tab {
        let tab = Tab(rawValue: UserDefaults.standard.string(forKey: "startTab") ?? "") ?? Tab.mail
        return tab == .tasks && !UserDefaults.standard.bool(forKey: "tasksEnabled") ? .mail : tab
    }

    /// Whether the user turned tasks on: asked again whenever the app comes back to the front.
    private func refreshTasksOn() async {
        guard scenePhase == .active, store.sample == nil, let enabled = try? await store.client.tasksEnabled() else { return }
        UserDefaults.standard.set(enabled, forKey: "tasksEnabled")
        tasksOn = enabled
        if !enabled, tab == .tasks { tab = .mail }
    }

    private struct ToastFeel: Equatable {
        let id: UUID
        let isError: Bool
        let canUndo: Bool

        init(_ toast: MailStore.Toast) {
            id = toast.id
            isError = toast.isError
            canUndo = toast.canUndo
        }
    }

    /// The bar of the mockups: the surface ground, a line on top, the ink for the chosen tab, grey for the others.
    private static func styleTabBar() {
        let appearance = UITabBarAppearance()
        appearance.configureWithOpaqueBackground()
        appearance.backgroundColor = UIColor.token(.surface)
        appearance.shadowColor = UIColor.token(.line)
        for layout in [appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance, appearance.compactInlineLayoutAppearance] {
            layout.normal.iconColor = UIColor.token(.ink2)
            layout.normal.titleTextAttributes = [.foregroundColor: UIColor.token(.ink2)]
            layout.selected.iconColor = UIColor.token(.ink)
            layout.selected.titleTextAttributes = [.foregroundColor: UIColor.token(.ink)]
        }
        UITabBar.appearance().standardAppearance = appearance
        UITabBar.appearance().scrollEdgeAppearance = appearance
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
