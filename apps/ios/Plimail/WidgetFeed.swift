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
    /// The signed-in client and the content choice, as AppModel last gave them: what a notification's refresh reads with.
    private var source: (client: PlimailClient, hidesContent: Bool)?

    /// Reads the server and writes the snapshot. `hidesContent`: the user hides the widgets' content (Réglages ›
    /// Verrouillage), so no sender, subject, event or task leaves the app. A read already under way, or one made less
    /// than 30 seconds ago (unless `force`), is enough, unless it was made with the other choice.
    func refresh(client: PlimailClient, hidesContent: Bool, force: Bool = false) {
        // A read under way for the other choice must not write its snapshot.
        if let source, source.hidesContent != hidesContent { cancelRead() }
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

    /// The user hides the widgets' content, or shows it again. Hidden at once, from the snapshot already written:
    /// without waiting for the server, or for a network at all. AppModel then reads the server again.
    func hidesContentChanged(_ hides: Bool) {
        cancelRead()
        lastRead = nil
        if let source { self.source = (source.client, hides) }
        guard hides, store.isAvailable, let shown = store.load(), !shown.hidesContent else { return }
        try? store.save(shown.withoutContent())
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func cancelRead() {
        running?.cancel()
        running = nil
        generation += 1
    }

    /// A new mail came in, or one was marked read from its notification, while the app runs.
    func mailChanged() {
        guard let source else { return }
        refresh(client: source.client, hidesContent: source.hidesContent, force: true)
    }

    /// A task was ticked, added, edited or deleted in the app: the widgets read the tasks again now, rather than
    /// after their own interval.
    func tasksChanged() {
        guard let source else { return }
        if var snapshot = store.load(), snapshot.todosReadAt != nil {
            snapshot.todosReadAt = nil
            try? store.save(snapshot)
        }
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
