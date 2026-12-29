import BackgroundTasks
import Foundation
import Network
import PlimailKit
import UIKit

/// Mail downloaded ahead of its opening (specs/mobile-offline.md): in the foreground after a list was read, and in the
/// background when iOS gives the app a refresh. Which messages and how much is `OfflineKeeper`'s and `OfflinePolicy`'s;
/// this is what the phone says about itself (the network, the battery, the room left) and when it runs.
@MainActor
enum OfflineKeep {
    /// `<bundle id>.offline`, listed in Info.plist's BGTaskSchedulerPermittedIdentifiers.
    static var taskIdentifier: String { (Bundle.main.bundleIdentifier ?? "plimail") + ".offline" }

    /// What a refused session does in the app (set by `AppModel`): signs out and goes to the sign-in.
    static var refused: (() -> Void)?
    private static var running = false
    private static var lastForeground: Date?
    /// A pass in the foreground at most this often.
    private static let interval: TimeInterval = 5 * 60

    static func conditions(background: Bool) -> OfflineConditions {
        let connectivity = Connectivity.shared
        UIDevice.current.isBatteryMonitoringEnabled = true
        let level = UIDevice.current.batteryLevel
        let lowBattery = ProcessInfo.processInfo.isLowPowerModeEnabled || (level >= 0 && level < 0.2)
        return OfflineConditions(
            metered: connectivity.isMetered, saving: connectivity.isConstrained || lowBattery, background: background,
            freeBytes: freeBytes())
    }

    static func freeBytes() -> Int64 {
        let values = try? URL.applicationSupportDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage ?? .max
    }

    static func run(client: PlimailClient, cache: MailCache, background: Bool, store: MailStore?) async {
        guard !running, Connectivity.shared.isOnline else { return }
        if !background, let last = lastForeground, Date.now.timeIntervalSince(last) < interval { return }
        running = true
        defer { running = false }
        lastForeground = .now
        let keeper = OfflineKeeper(
            source: client.offlineSource, cache: cache, userWaiting: { await MainActor.run { (store?.waiting ?? 0) > 0 } })
        let report = await keeper.run(conditions: conditions(background: background))
        if report.stopped == .refused {
            // The kept mail is already erased by the keeper. A launch without the app's model has none to sign out.
            if let refused { return refused() }
            AppModel.forgetLocalMail()
            PhoneContacts.forget()
        }
    }

    // MARK: Background

    /// Called once, before the app finishes launching.
    static func register() {
        // On the main queue: this closure is the main actor's, and Swift stops the app when it runs anywhere else. Without a
        // queue iOS calls it on one of its own.
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: .main) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            let work = Task { @MainActor in
                await runInBackground()
                task.setTaskCompleted(success: true)
            }
            // iOS does not say where it calls this one: `@Sendable`, it is nobody's.
            task.expirationHandler = { @Sendable in work.cancel() }
            Task { @MainActor in schedule() }
        }
    }

    /// Asks iOS for a refresh in an hour or more, as it schedules them.
    static func schedule() {
        let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
        request.earliestBeginDate = .now.addingTimeInterval(60 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    /// The signed-in phone's mail, with the session and the credential this launch can read; nothing when it cannot (a
    /// phone not yet unlocked since its restart, or signed out).
    private static func runInBackground() async {
        guard let client = AppModel.savedClient(), client.hasCredential,
            let session = MailCache.session(root: MailCache.root), session.serverURL == client.serverURL
        else { return }
        let cache = MailCache(root: MailCache.root, serverURL: session.serverURL, userId: session.user.id)
        await run(client: client, cache: cache, background: true, store: nil)
        // Without waiting for the app to be opened: a dead registration is what keeps the user from opening it.
        guard !Task.isCancelled else { return }
        await PushCenter.shared.renewIfDue(client: client)
        guard !Task.isCancelled, client.hasCredential else { return }
        await PhoneContacts.refreshInBackground(client: client, user: session.user)
    }
}
