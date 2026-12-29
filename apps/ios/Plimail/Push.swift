import Foundation
import Observation
import PlimailKit
import PlimailPush
import UIKit
import UserNotifications

/// The APNs token, which SwiftUI has no hook for, and what the user does with a notification.
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Before the launch ends, or the tap that launched the app is lost.
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.setNotificationCategories(PushCenter.categories)
        // The refresh in which mail is downloaded ahead of its opening: registered before the launch ends.
        MainActor.assumeIsolated { OfflineKeep.register() }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushCenter.shared.received(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        PushCenter.shared.received(nil)
    }

    // Both run off the main thread: nonisolated, and only Sendable values go on to the main actor.

    /// In the app, the inbox is right there: no sound, but the banner, in case another tab is open.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        // A message of the conversation that is open on screen is already there: no banner (the server holds its push
        // back too once the app has said what is open, but a frame may be in flight).
        if let conversation = ChatMessageNotification.conversationId(userInfo: notification.request.content.userInfo),
            OpenConversation.shared.id == conversation
        {
            return []
        }
        // A reminder rings in the app too: the agenda may not be on screen.
        if ReminderNotification.link(userInfo: notification.request.content.userInfo) != nil {
            return [.banner, .list, .sound]
        }
        return [.banner, .list, .badge]
    }

    /// The instance's silent push (`mail_changed`, `chat_read`): mail was read, moved or deleted, or a conversation read, on
    /// another device. Runs in the
    /// background for a few seconds; a phone where the app was force-quit gets nothing, and the app clears on return.
    // Main actor (UIApplicationDelegate's): `userInfo` is not Sendable, so it must not cross into a nonisolated method.
    func application(
        _ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        guard SilentPush.isMailChanged(userInfo: userInfo) else { return .noData }
        let removed = await PushCenter.shared.clearStale()
        // Whatever was taken off: the icon counts what is unread, not what the notification centre still shows.
        await PushCenter.shared.refreshBadge()
        return removed ? .newData : .noData
    }

    /// With its completion handler, not `async`: UIKit wants to hear the end on the main thread, or it stops the app, and an
    /// `async` one says it from wherever it ended.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let action = response.actionIdentifier
        let userInfo = response.notification.request.content.userInfo
        let reminder = ReminderNotification.link(userInfo: userInfo)
        let conversation = ChatMessageNotification.conversationId(userInfo: userInfo)
        let message = ChatMessageNotification.messageId(userInfo: userInfo)
        let link = MailLink(userInfo: userInfo)
        // Called once, on the main actor.
        nonisolated(unsafe) let done = completionHandler
        Task { @MainActor in
            if let reminder {
                ReminderCenter.shared.open(eventId: reminder.0, start: reminder.1)
            } else if let conversation {
                ChatLinkCenter.shared.open(conversation, message: message)
            } else if let link {
                await Self.respond(action, to: link)
            }
            done()
        }
    }

    private static func respond(_ action: String, to link: MailLink) async {
        await PushCenter.shared.respond(action, to: link)
    }
}

/// Registers this phone for push once signed in (specs/api/push.md): the instance's `push.config`, the
/// permission, the APNs token, the relay, then `push.registerDevice` with this install's keys; then keeps it alive (PushKeeper). Nothing happens
/// on a server without a relay, nor without the `aps-environment` entitlement (`PLIMAIL_PUSH = YES` in
/// Local.xcconfig, a paid Apple account): iOS then refuses the token. The keys go to the App Group's Keychain,
/// where the Notification Service Extension reads them to decrypt each push.
@MainActor @Observable
final class PushCenter {
    static let shared = PushCenter()

    /// A tapped notification's message: the inbox opens it, then sets this back to nil.
    var opening: MailLink?

    private static let installKey = "pushInstallId"
    private static let relayKey = "pushRelay"
    private static let registeredKey = "pushRegisteredAt"
    private static let triedKey = "pushTriedAt"
    /// What the phone knows of its registration (`PushMemory`); the four above are those of the versions before 0.1.37.
    private static let memoryKey = "pushMemory"
    @ObservationIgnored private var waiting: CheckedContinuation<Data?, Never>?
    private let defaults = UserDefaults.standard
    /// The signed-in client, for "Marquer comme lu" while the app runs.
    @ObservationIgnored private var client: PlimailClient?
    /// The unread chat messages as the chat tab counts them, nil while unknown. Set by the main screen.
    @ObservationIgnored var chatUnread: @MainActor () -> Int? = { nil }
    /// The last known parts of the icon's number.
    @ObservationIgnored private var lastMail: Int?
    @ObservationIgnored private var lastChat: Int?
    /// Why this phone gets nothing, for Réglages › Notifications.
    private(set) var problem: PushMemory.Problem? = PushCenter.loadMemory().problem
    /// One look, or one registration, at a time.
    @ObservationIgnored private var keeping = false
    /// The order of a sign-out, and what a registration under way looks at before it keeps anything.
    @ObservationIgnored private let signOut = PushSignOut()

    /// What the earlier versions kept to unregister from the relay later.
    private struct Saved: Codable {
        var origin: URL
        var registration: RelayRegistration
        var apnsToken: String
    }

    /// "Marquer comme lu" asks for the phone to be unlocked: the app's own PIN does not guard the lock screen.
    static var mailCategory: UNNotificationCategory {
        let read = UNNotificationAction(
            identifier: MailNotification.markReadAction, title: String(localized: "Marquer comme lu"),
            options: [.authenticationRequired])
        return UNNotificationCategory(
            identifier: MailNotification.category, actions: [read], intentIdentifiers: [],
            hiddenPreviewsBodyPlaceholder: NotificationKind.mail.hiddenBody, options: [])
    }

    /// One category per kind. Chat and agenda have no action; they exist so each kind's hidden-preview placeholder
    /// says what it is.
    static var categories: Set<UNNotificationCategory> {
        let chat = UNNotificationCategory(
            identifier: ChatMessageNotification.category, actions: [], intentIdentifiers: [],
            hiddenPreviewsBodyPlaceholder: NotificationKind.chat.hiddenBody, options: [])
        let calendar = UNNotificationCategory(
            identifier: CalendarReminderNotification.category, actions: [], intentIdentifiers: [],
            hiddenPreviewsBodyPlaceholder: NotificationKind.calendar.hiddenBody, options: [])
        return [mailCategory, chat, calendar]
    }

    /// Where the choice of what a notification shows is kept: the App Group's defaults, which the Notification
    /// Service Extension reads at each push; this app's own without an App Group (no extension can decrypt then).
    static var previewDefaults: UserDefaults { NotificationPreview.mainDefaults ?? .standard }

    /// What a notification shows (Réglages › Notifications): the sender, the subject and the start of the text
    /// unless the user chose less. The app's PIN does not change it.
    var preview: NotificationPreview { NotificationPreview.load(from: Self.previewDefaults) }

    func received(_ token: Data?) {
        waiting?.resume(returning: token)
        waiting = nil
    }

    /// The language of the notification text: `fr-CH`, without the user's preference extensions (`-u-hc-h23…`).
    static var pushLocale: String {
        Locale.current.identifier(.bcp47).components(separatedBy: "-u-").first ?? "en"
    }

    /// The app is back on screen, or refreshed in the background: the registration is looked at (PushKeeper). Never a question to
    /// the user: one who was not asked yet is asked at a launch.
    func renewIfDue(client: PlimailClient) async {
        guard PushKeeper.mayLook(Self.loadMemory()),
            await UNUserNotificationCenter.current().notificationSettings().authorizationStatus != .notDetermined
        else { return }
        await enable(client: client)
    }

    /// A new sign-in: the server drops a registration with the sign-in it belonged to, and one kept from before (a session that ended
    /// while the app was closed) would pass for standing, then for one the user took off from another device.
    func signedIn(client: PlimailClient) async {
        signOut.signedIn()
        forgetRegistration()
        let session = signOut.session
        // A registration of the session before ends first: it may still have one to give back to the relay.
        while keeping, session == signOut.session { try? await Task.sleep(for: .milliseconds(200)) }
        guard session == signOut.session else { return }
        await enable(client: client)
    }

    private func forgetRegistration() {
        for key in [Self.memoryKey, Self.installKey, Self.relayKey, Self.registeredKey, Self.triedKey] { defaults.removeObject(forKey: key) }
        problem = nil
    }

    /// At each launch, once signed in: registers this phone, or looks whether its registration still stands.
    func enable(client: PlimailClient) async {
        self.client = client
        guard await signOut.settled() else { return }
        guard !keeping, PushKeeper.mayLook(Self.loadMemory()) else { return }
        let center = UNUserNotificationCenter.current()
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined:
            // The server first: no permission asked where push cannot work.
            guard let config = try? await client.pushConfig(), config.isAvailable,
                (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) == true
            else { return }
        case .authorized, .provisional, .ephemeral:
            break
        default:
            return
        }
        guard !keeping else { return }
        keeping = true
        defer { keeping = false }
        await keeper(client).look()
    }

    /// « Réactiver », or a choice the server must know: at once. False when it did not work.
    func register(client: PlimailClient) async -> Bool {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: break
        default: return false
        }
        guard await signOut.settled() else { return false }
        while keeping, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(200)) }
        guard !Task.isCancelled else { return false }
        keeping = true
        defer { keeping = false }
        do {
            try await keeper(client).ask()
            return true
        } catch {
            return false
        }
    }

    private func keeper(_ client: PlimailClient) -> PushKeeper {
        let session = signOut.session
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        let previews = preview.asksServerForPreviews
        return PushKeeper(
            memory: Self.loadMemory(), version: version, previews: previews,
            ports: PushPorts(
                held: { try await client.pushDevices() },
                config: { try await client.pushConfig() },
                token: { fresh in
                    if fresh { UIApplication.shared.unregisterForRemoteNotifications() }
                    return await self.apnsToken()?.map { String(format: "%02x", $0) }.joined()
                },
                enter: { relay, token, vapid in
                    try await PushRelay(origin: relay).register(
                        apnsToken: token, applicationServerKey: vapid, sandbox: sandbox, bundleId: Bundle.main.bundleIdentifier)
                },
                leave: { relay, registration, token in
                    try? await PushRelay(origin: relay).unregister(registration, apnsToken: token)
                },
                register: { registration in
                    let keys = try PushKeyStore.main.loadOrCreate()
                    // The post-quantum layer where CryptoKit has X-Wing; without it (or its seed), RFC 8291 alone as before.
                    var xwing: String?
                    if #available(iOS 26, *) { xwing = try? PushKeyStore.main.loadOrCreateXWingPublicKey() }
                    return try await client.registerPushDevice(
                        endpoint: registration.endpoint, p256dh: keys.p256dh, auth: keys.auth, xwing: xwing,
                        appVersion: version, locale: Self.pushLocale, previews: previews)
                },
                unregister: { id in try? await client.unregisterPushDevice(id: id) },
                save: { memory in
                    guard self.signOut.session == session else { return }
                    self.save(memory)
                }))
    }

    private static func loadMemory() -> PushMemory {
        let defaults = UserDefaults.standard
        if let data = defaults.data(forKey: memoryKey), let memory = try? JSONDecoder().decode(PushMemory.self, from: data) { return memory }
        // An earlier version's registration.
        guard let id = defaults.string(forKey: installKey), let data = defaults.data(forKey: relayKey),
            let saved = try? JSONDecoder().decode(Saved.self, from: data)
        else { return PushMemory() }
        return PushMemory(
            install: .init(
                id: id, relay: saved.origin, registration: saved.registration, apnsToken: saved.apnsToken,
                registeredAt: defaults.object(forKey: registeredKey) as? Date ?? .distantPast))
    }

    private func save(_ memory: PushMemory) {
        guard let data = try? JSONEncoder().encode(memory) else { return }
        defaults.set(data, forKey: Self.memoryKey)
        for old in [Self.installKey, Self.relayKey, Self.registeredKey, Self.triedKey] { defaults.removeObject(forKey: old) }
        problem = memory.problem
    }

    /// The extension follows at its next push. The instance is asked again only when what it sends changes
    /// (`previews`): registering again updates the install (same endpoint, same id).
    func setPreview(_ choice: NotificationPreview) async {
        let before = preview
        choice.save(to: Self.previewDefaults)
        await ReminderCenter.shared.previewChanged()
        guard before.asksServerForPreviews != choice.asksServerForPreviews,
            Self.loadMemory().install != nil, let client
        else { return }
        _ = await register(client: client)
    }

    /// On sign-out: the keys go (a push still on its way no longer decrypts) and so do the account's notifications, the instance
    /// stops pushing to this install, and the relay forgets the APNs token (PushSignOut). The task ends once the instance was told.
    @discardableResult
    func disable(client: PlimailClient?) -> Task<Void, Never> {
        signOut.leave(
            Self.loadMemory().install,
            forget: {
                forgetRegistration()
                PushKeyStore.main.delete()
                self.client = nil
                opening = nil
                lastMail = nil
                lastChat = nil
                chatUnread = { nil }
                UNUserNotificationCenter.current().removeAllDeliveredNotifications()
                BadgeMemory(Self.previewDefaults).write(0)
            },
            clear: { isStillOut in
                try? await UNUserNotificationCenter.current().setBadgeCount(0)
                await ReminderCenter.shared.clear(isStillOut: isStillOut)
            },
            instance: { id in try? await client?.unregisterPushDevice(id: id) },
            relay: { install in
                // Leaving the app right after must not keep it from the relay.
                let background = BackgroundTime("Plimail relay")
                try? await PushRelay(origin: install.relay).unregister(install.registration, apnsToken: install.apnsToken)
                background.end()
            })
    }

    /// The mail screen lived on while the server was told of the sign-out: what it scheduled or counted meanwhile goes too.
    func forgetMeanwhile() {
        signOut.screensGone()
        let session = signOut.session
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        BadgeMemory(Self.previewDefaults).write(0)
        Task {
            await ReminderCenter.shared.clear { self.signOut.session == session }
            guard signOut.session == session else { return }
            try? await UNUserNotificationCenter.current().setBadgeCount(0)
        }
    }

    /// A tap opens the message; "Marquer comme lu" marks it without opening the app.
    func respond(_ action: String, to link: MailLink) async {
        switch action {
        case UNNotificationDefaultActionIdentifier:
            opening = link
        case MailNotification.markReadAction:
            // The app may have been launched in the background for this: the saved server and credential then.
            guard let client = client ?? AppModel.savedClient(), client.hasCredential else { return }
            do { try await client.setRead(messageId: link.messageId, true) } catch { return }
            // The notification's own action only dismisses that one: its twins go too, the list follows, the badge drops.
            let center = UNUserNotificationCenter.current()
            let delivered = await center.deliveredNotifications()
            center.removeDeliveredNotifications(
                withIdentifiers: MailLink.identifiers(
                    of: link.messageId,
                    in: delivered.map { ($0.request.identifier, $0.request.content.userInfo) }))
            MailReadEvent.post(messageId: link.messageId)
            await refreshBadge(client: client, markedRead: 1)
        default:
            break
        }
    }

    /// Takes off the screen what was dealt with on another device: mail and chat. True when something was removed. The
    /// icon is the caller's to refresh.
    @discardableResult
    func clearStale() async -> Bool {
        async let mail = clearStaleMail()
        async let chat = clearStaleChats()
        let removed = await (mail, chat)
        return removed.0 || removed.1
    }

    /// Takes off the screen the notifications of the conversations with nothing left to read. One read of the list; when
    /// it fails (offline, an error), they all stay.
    private func clearStaleChats() async -> Bool {
        guard let client = client ?? AppModel.savedClient(), client.hasCredential else { return false }
        let center = UNUserNotificationCenter.current()
        // Before the list: a message that arrives in between is not among them.
        let delivered = await center.deliveredNotifications()
            .compactMap { DeliveredChat(identifier: $0.request.identifier, userInfo: $0.request.content.userInfo) }
        guard !delivered.isEmpty, let conversations = try? await client.chatConversations() else { return false }
        let unread = Dictionary(conversations.map { ($0.id, $0.unread) }, uniquingKeysWith: max)
        let stale = StaleNotifications.identifiers(chats: delivered, unread: unread)
        guard !stale.isEmpty else { return false }
        center.removeDeliveredNotifications(withIdentifiers: stale)
        return true
    }

    /// The conversation was read in the app: its notifications go.
    func clearChat(_ conversationId: String) {
        Task {
            let center = UNUserNotificationCenter.current()
            let delivered = await center.deliveredNotifications()
                .compactMap { DeliveredChat(identifier: $0.request.identifier, userInfo: $0.request.content.userInfo) }
            let read = StaleNotifications.identifiers(
                chats: delivered.filter { $0.conversationId.caseInsensitiveCompare(conversationId) == .orderedSame },
                unread: [:])
            if !read.isEmpty { center.removeDeliveredNotifications(withIdentifiers: read) }
        }
    }

    /// Takes off the screen the notifications of mail that is gone, read, or no longer in the folder it arrived in.
    /// Each message is looked up on the server; one that cannot be (offline, an error) keeps its notification, so a
    /// new mail is never removed by mistake. True when something was removed.
    private func clearStaleMail() async -> Bool {
        guard let client = client ?? AppModel.savedClient(), client.hasCredential else { return false }
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
            .compactMap { DeliveredMail(identifier: $0.request.identifier, userInfo: $0.request.content.userInfo) }
        // A bounded look-up: the newest ones are what a lock screen shows.
        let ids = Array(Set(delivered.map(\.link.messageId)).prefix(40))
        guard !ids.isEmpty else { return false }
        var states: [String: MailState] = [:]
        await withTaskGroup(of: (String, MailState).self) { group in
            for id in ids {
                group.addTask {
                    do {
                        let detail = try await client.message(id: id)
                        return (id, detail.isRead ? .read : .unread(folder: detail.folder))
                    } catch PlimailError.rejected("notFound", _) {
                        return (id, .gone)
                    } catch {
                        return (id, .unknown)
                    }
                }
            }
            for await (id, state) in group { states[id] = state }
        }
        let stale = StaleNotifications.identifiers(delivered: delivered, states: states)
        guard !stale.isEmpty else { return false }
        center.removeDeliveredNotifications(withIdentifiers: stale)
        return true
    }

    /// The icon's badge: the unread INBOX mail plus the unread chat (the number of the chat tab). After a read, in the
    /// app or elsewhere, when the chat count changes, and when the app comes back to the screen. A part that cannot
    /// be read keeps its last value; with nothing known and nothing read, the icon stays as it is.
    func refreshBadge(client: PlimailClient? = nil, markedRead: Int = 0) async {
        guard let client = client ?? self.client ?? AppModel.savedClient(), client.hasCredential else { return }
        let session = signOut.session
        let mail = await client.unreadInboxTotal()
        // The chat tab follows the server only while the app is on screen. For "Marquer comme lu" on a notification its
        // number is old (or there is none), and would undo what the pushes put on the icon: the server is asked.
        var chat = chatUnread()
        if UIApplication.shared.applicationState == .background, let me = try? await client.chatMe() { chat = me.unreadTotal }
        // After the awaits: signed out meanwhile, the icon was cleared and stays so.
        guard session == signOut.session else { return }
        guard
            let value = AppBadge.value(
                mail: mail, chat: chat, lastMail: lastMail, lastChat: lastChat,
                current: BadgeMemory(Self.previewDefaults).value, markedRead: markedRead)
        else { return }
        if let mail { lastMail = mail } else if markedRead > 0, let last = lastMail { lastMail = max(last - markedRead, 0) }
        if let chat { lastChat = chat }
        // Written first: the extension may set the icon meanwhile, and it writes after us.
        BadgeMemory(Self.previewDefaults).write(value)
        try? await UNUserNotificationCenter.current().setBadgeCount(value)
    }

    private func apnsToken() async -> Data? {
        received(nil)
        // Without a network iOS may answer nothing at all.
        let limit = Task {
            do { try await Task.sleep(for: .seconds(20)) } catch { return }
            received(nil)
        }
        defer { limit.cancel() }
        return await withCheckedContinuation { continuation in
            waiting = continuation
            UIApplication.shared.registerForRemoteNotifications()
        }
    }
}
