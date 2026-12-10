import Foundation
import Observation
import PlimailKit
import PlimailPush
import PlimailWidgetData
import UIKit
import WidgetKit

/// Keeps the widgets' snapshot (WidgetSnapshot) up to date: the app reads the server when it opens, when it leaves
/// the screen (after mail was read) and when a notification comes in while it runs, writes the snapshot into the App
/// Group's container and asks WidgetKit to draw the widgets again. Without the App Group (a build signed without it)
/// nothing is read: the widgets ask to open Plimail.
@MainActor
final class WidgetFeed {
    static let shared = WidgetFeed()

    /// No more than one read of the server in this time, unless something new came in.
    private static let minimumInterval: TimeInterval = 30

    private let store = WidgetSnapshotStore.main
    private var running: Task<Void, Never>?
    /// Which read `running` is: a cancelled one must not clear the handle of the next.
    private var generation = 0
    private var lastRead: Date?
    /// The signed-in client and its lock, as AppModel last gave them: what a notification's refresh reads with.
    private var source: (client: PlimailClient, hidesContent: Bool)?

    /// Reads the server and writes the snapshot. `hidesContent`: the account's PIN locks the app, so no sender, subject
    /// or event leaves it. A read already under way, or one made less than 30 seconds ago (unless `force`), is enough.
    func refresh(client: PlimailClient, hidesContent: Bool, force: Bool = false) {
        source = (client, hidesContent)
        guard store.isAvailable, client.hasCredential, running == nil else { return }
        if !force, let lastRead, Date.now.timeIntervalSince(lastRead) < Self.minimumInterval { return }
        lastRead = .now
        generation += 1
        let mine = generation
        let store = self.store
        let background = BackgroundTime()
        running = Task {
            let previous = store.load()
            let snapshot = await client.widgetSnapshot(previous: previous, hidesContent: hidesContent)
            // A sign-out while the server answered: nothing of the account goes back into the container.
            if !Task.isCancelled, let snapshot, snapshot != previous {
                try? store.save(snapshot)
                WidgetCenter.shared.reloadAllTimelines()
            }
            if self.generation == mine { self.running = nil }
            background.end()
        }
    }

    /// A new mail came in, or one was marked read from its notification, while the app runs.
    func mailChanged() {
        guard let source else { return }
        refresh(client: source.client, hidesContent: source.hidesContent, force: true)
    }

    /// On sign-out: the widgets forget the account at once.
    func clear() {
        source = nil
        running?.cancel()
        running = nil
        generation += 1
        lastRead = nil
        guard store.isAvailable else { return }
        store.clear()
        WidgetCenter.shared.reloadAllTimelines()
    }
}

/// A few seconds more to finish writing the snapshot when the app leaves the screen.
@MainActor
private final class BackgroundTime {
    private var id = UIBackgroundTaskIdentifier.invalid

    init() {
        // iOS calls this on the main thread when the time is up.
        id = UIApplication.shared.beginBackgroundTask(withName: "Plimail widgets") { [weak self] in
            MainActor.assumeIsolated { BackgroundTime.end(self) }
        }
    }

    private static func end(_ time: BackgroundTime?) {
        time?.end()
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

/// A tap on a widget (WidgetLink): the tab it asks for, and the message to open, which goes the way of a tapped
/// notification (PushCenter.opening, read by InboxView).
@MainActor @Observable
final class WidgetRoute {
    static let shared = WidgetRoute()

    /// MainView shows it, then sets it back to nil.
    var tab: MainView.Tab?

    func open(_ url: URL) {
        guard let link = WidgetLink(url: url) else { return }
        switch link {
        case .inbox:
            tab = .mail
        case .agenda:
            tab = .agenda
        case .message(let accountId, let messageId):
            tab = .mail
            if let mail = MailLink(accountId: accountId, messageId: messageId) { PushCenter.shared.opening = mail }
        }
    }
}
