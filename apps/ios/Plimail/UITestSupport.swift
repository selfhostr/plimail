import PlimailKit
import PlimailPush
import SwiftUI

// What the UI tests of the bar need from inside the app; nothing of it is in a Release build.

#if DEBUG
/// `-uiTestLinks`: a test posts a Darwin notification, and the app does what a tap on the real notification or widget
/// does (the simulator's own can only be sent from the Mac, not from a test). The ids come with the launch arguments.
@MainActor
enum UITestLinks {
    static let prefix = "plimail.uitest."

    static func start() {
        guard ProcessInfo.processInfo.arguments.contains("-uiTestLinks") else { return }
        for name in ["chat", "chat2", "mail", "reminder", "widget"] {
            CFNotificationCenterAddObserver(
                CFNotificationCenterGetDarwinNotifyCenter(), nil,
                { _, _, name, _, _ in
                    guard let name = name?.rawValue as String? else { return }
                    Task { @MainActor in UITestLinks.open(String(name.dropFirst(UITestLinks.prefix.count))) }
                }, (prefix + name) as CFString, nil, .deliverImmediately)
        }
    }

    private static func open(_ name: String) {
        let defaults = UserDefaults.standard
        switch name {
        case "chat": ChatLinkCenter.shared.opening = defaults.string(forKey: "uiTestChat")
        case "chat2": ChatLinkCenter.shared.opening = defaults.string(forKey: "uiTestChat2")
        case "mail":
            let account = "3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11"  // the mock's first account
            guard let id = defaults.string(forKey: "uiTestMail"), let link = MailLink(accountId: account, messageId: id)
            else { return }
            PushCenter.shared.opening = link
        case "reminder": ReminderCenter.shared.open(eventId: "none", start: .now)
        case "widget": WidgetRoute.shared.tab = .agenda
        default: break
        }
    }
}

/// `-uiTestTraceBar`: every place the bar was drawn at and every time it left, for a test to read once the gesture is
/// over: a jump lasts less than a reading of the screen.
@MainActor @Observable
final class UITestBarTrace {
    static let shared = UITestBarTrace()
    static let isOn = ProcessInfo.processInfo.arguments.contains("-uiTestTraceBar")
    private(set) var events: [String] = []

    func add(_ event: String) { if Self.isOn, events.last != event { events.append(event) } }
}
#endif

extension View {
    /// On the bar: records its places.
    @ViewBuilder func tracesBar() -> some View {
        #if DEBUG
        background {
            GeometryReader { geometry in
                Color.clear
                    .onChange(of: geometry.frame(in: .global).maxY.rounded(), initial: true) { _, y in
                        UITestBarTrace.shared.add("\(Int(y))")
                    }
                    .onDisappear { UITestBarTrace.shared.add("gone") }
            }
        }
        #else
        self
        #endif
    }

    /// On the shell: when the bar is asked to go or to come back. One that comes back before it was gone leaves no other trace.
    @ViewBuilder func tracesBarState(_ shown: Bool) -> some View {
        #if DEBUG
        onChange(of: shown) { _, now in UITestBarTrace.shared.add(now ? "shown" : "hidden") }
        #else
        self
        #endif
    }

    /// On the shell: the record, read by a test as this element's label.
    @ViewBuilder func showsBarTrace() -> some View {
        #if DEBUG
        overlay(alignment: .top) {
            if UITestBarTrace.isOn {
                Text(UITestBarTrace.shared.events.joined(separator: " "))
                    .font(.system(size: 1)).foregroundStyle(.clear).frame(width: 1, height: 1)
                    .accessibilityIdentifier("shellBarTrace")
                    .allowsHitTesting(false)
            }
        }
        #else
        self
        #endif
    }
}

/// `-uiTestMissedFile <name>`: the composer opens as if this file could not be attached.
enum UITestMissedFile {
    #if DEBUG
    static let initial = MissedFiles(UserDefaults.standard.string(forKey: "uiTestMissedFile").map { [$0] } ?? [])
    #else
    static let initial = MissedFiles()
    #endif
}
