public import Foundation
import HTTPTypes

// Keeping this phone's push registration alive (specs/api/push.md, « Keeping a registration alive »): nobody tells an app that
// its registration is dead, so the app asks. The same rule as Android's (PushRegistrar.kt).

/// What the instance holds of this user's phones (`push.listDevices`).
public struct PushHeld: Sendable, Equatable {
    public struct Device: Sendable, Equatable {
        public var id: String
        public var lastPushAt: Date?
        public var previews: Bool?

        public init(id: String, lastPushAt: Date? = nil, previews: Bool? = nil) {
            self.id = id
            self.lastPushAt = lastPushAt
            self.previews = previews
        }
    }

    public var devices: [Device]
    /// Those of `push.config`; nil on an older server, which does not say them here.
    public var vapidPublicKey: String?
    public var relayURL: URL?

    public init(devices: [Device], vapidPublicKey: String? = nil, relayURL: URL? = nil) {
        self.devices = devices
        self.vapidPublicKey = vapidPublicKey
        self.relayURL = relayURL
    }

    init?(json: [String: Any]) {
        guard let list = json["devices"] as? [[String: Any]] else { return nil }
        devices = list.compactMap { device in
            guard let id = device["id"] as? String else { return nil }
            return Device(
                id: id, lastPushAt: (device["lastPushAt"] as? String).flatMap(PlimailClient.instant), previews: device["previews"] as? Bool)
        }
        vapidPublicKey = (json["vapidPublicKey"] as? String)?.nilIfEmpty
        relayURL = (json["relayUrl"] as? String).flatMap(URL.init(string:))
    }
}

extension PlimailClient {
    public func pushDevices() async throws -> PushHeld {
        let (status, data) = try await rawJSON(.get, "/api/push/devices", operation: "push_listDevices")
        guard status == 200, let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let held = PushHeld(json: json)
        else { throw PlimailError.rejected("status\(status)", message: nil) }
        return held
    }
}

/// What this phone knows of its registration, kept between launches.
public struct PushMemory: Codable, Sendable, Equatable {
    /// A registration that worked: with whom, and what for.
    public struct Install: Codable, Sendable, Equatable {
        /// The instance's id of it.
        public var id: String
        public var relay: URL
        public var registration: RelayRegistration
        public var apnsToken: String
        /// Nil for one made by a version of the app that did not keep them: made again at the first look.
        public var vapid: String?
        public var previews: Bool?
        public var features: [String]?
        public var registeredAt: Date

        public init(
            id: String, relay: URL, registration: RelayRegistration, apnsToken: String, vapid: String? = nil, previews: Bool? = nil,
            features: [String]? = nil, registeredAt: Date
        ) {
            self.id = id
            self.relay = relay
            self.registration = registration
            self.apnsToken = apnsToken
            self.vapid = vapid
            self.previews = previews
            self.features = features
            self.registeredAt = registeredAt
        }
    }

    public enum Problem: String, Codable, Sendable {
        /// Taken off from another device: it stays off until the user asks.
        case removed
        /// It gets nothing, and could not be put right.
        case notRegistered

        /// What Réglages › Notifications says, with a button.
        public var text: Translated {
            switch self {
            case .removed:
                Translated(
                    fr: "Cet iPhone a été retiré des notifications depuis un autre appareil.",
                    en: "This iPhone was removed from the notifications on another device.",
                    de: "Dieses iPhone wurde auf einem anderen Gerät aus den Benachrichtigungen entfernt.",
                    it: "Questo iPhone è stato rimosso dalle notifiche da un altro dispositivo.")
            case .notRegistered:
                Translated(
                    fr: "Cet iPhone ne reçoit plus les notifications.", en: "This iPhone no longer receives notifications.",
                    de: "Dieses iPhone erhält keine Benachrichtigungen mehr.", it: "Questo iPhone non riceve più le notifiche.")
            }
        }

        public static let reactivate = Translated(fr: "Réactiver", en: "Turn back on", de: "Wieder aktivieren", it: "Riattiva")
        public static let notReactivated = Translated(
            fr: "Les notifications n'ont pas pu être réactivées. Vérifiez la connexion, et qu'elles sont autorisées pour Plimail dans les réglages de l'iPhone.",
            en: "Notifications could not be turned back on. Check the connection, and that they are allowed for Plimail in the iPhone settings.",
            de: "Die Benachrichtigungen konnten nicht wieder aktiviert werden. Prüfen Sie die Verbindung und ob sie für Plimail in den iPhone-Einstellungen erlaubt sind.",
            it: "Non è stato possibile riattivare le notifiche. Controlla la connessione e che siano consentite per Plimail nelle impostazioni dell'iPhone.")
    }

    public var install: Install?
    /// The instance no longer has it.
    public var isGone = false
    /// The instance has it, but its key or its relay is no longer the one it was made with.
    public var isStale = false
    /// How many times in a row it was lost, with no push delivered between.
    public var lost = 0
    public var triedAt: Date?
    public var nextCheckAt: Date?
    public var checkedVersion: String?
    public var problem: Problem?

    public init(install: Install? = nil) { self.install = install }
}

/// What the keeper asks of the world: the instance, the relay, APNs and the phone's memory.
@MainActor public struct PushPorts {
    public var held: @MainActor () async throws -> PushHeld
    public var config: @MainActor () async throws -> PushConfig
    /// The APNs token in hex, a new one when `fresh`; nil when iOS gives none.
    public var token: @MainActor (_ fresh: Bool) async -> String?
    public var enter: @MainActor (_ relay: URL, _ apnsToken: String, _ vapid: String) async throws -> RelayRegistration
    public var leave: @MainActor (_ relay: URL, _ registration: RelayRegistration, _ apnsToken: String) async -> Void
    /// `push.registerDevice`: the install's id.
    public var register: @MainActor (RelayRegistration) async throws -> String
    public var unregister: @MainActor (_ id: String) async -> Void
    public var save: @MainActor (PushMemory) -> Void

    public init(
        held: @escaping @MainActor () async throws -> PushHeld, config: @escaping @MainActor () async throws -> PushConfig,
        token: @escaping @MainActor (_ fresh: Bool) async -> String?,
        enter: @escaping @MainActor (_ relay: URL, _ apnsToken: String, _ vapid: String) async throws -> RelayRegistration,
        leave: @escaping @MainActor (_ relay: URL, _ registration: RelayRegistration, _ apnsToken: String) async -> Void,
        register: @escaping @MainActor (RelayRegistration) async throws -> String, unregister: @escaping @MainActor (_ id: String) async -> Void,
        save: @escaping @MainActor (PushMemory) -> Void
    ) {
        self.held = held
        self.config = config
        self.token = token
        self.enter = enter
        self.leave = leave
        self.register = register
        self.unregister = unregister
        self.save = save
    }
}

/// One look, or one registration, at a time: made with what the phone knows, dropped once done.
@MainActor public final class PushKeeper {
    static let hour: TimeInterval = 3_600
    static let day: TimeInterval = 24 * hour
    static let week: TimeInterval = 7 * day
    /// Well before the relay's 60 days for a registration that never got a push.
    static let quiet: TimeInterval = 30 * day

    public private(set) var memory: PushMemory { didSet { if memory != oldValue { ports.save(memory) } } }
    private let ports: PushPorts
    private let version: String
    private let previews: Bool
    private let now: @MainActor () -> Date

    /// `previews`: what the user lets the pushes carry now; `version`: the app's.
    public init(memory: PushMemory, version: String, previews: Bool, ports: PushPorts, now: @escaping @MainActor () -> Date = { .now }) {
        self.memory = memory
        self.version = version
        self.previews = previews
        self.ports = ports
        self.now = now
    }

    private enum Refusal: Error { case removedElsewhere, notConfigured, noToken }

    /// Whether the app may look by itself: not on a phone taken off on purpose, and at most once an hour.
    public static func mayLook(_ memory: PushMemory, now: Date = .now) -> Bool {
        guard memory.problem != .removed else { return false }
        // A clock set back does not hold anything up.
        guard let tried = memory.triedAt, tried <= now else { return true }
        return now.timeIntervalSince(tried) >= hour
    }

    /// The app by itself, at a launch or on a return: registers when there is no registration or when it is not for this token
    /// or this choice; else asks the instance about it once a week and after an update of the app.
    public func look() async {
        guard Self.mayLook(memory, now: now()), let token = await ports.token(false) else { return }
        guard let install = memory.install, !memory.isGone, !memory.isStale, install.apnsToken == token, install.previews == previews,
            install.features == PushFeatures.supported
        else { return await attempt(listed: false) }
        if checkIsDue { await check(install) }
    }

    /// The user asks: it does not wait, and whoever took this phone off before, it goes back on. Throws when it did not work.
    public func ask() async throws {
        memory.isGone = false
        memory.triedAt = now()
        do {
            try await register()
        } catch {
            failed(error)
            throw error
        }
    }

    private var checkIsDue: Bool {
        guard memory.checkedVersion == version, let next = memory.nextCheckAt else { return true }
        let wait = next.timeIntervalSince(now())
        return wait <= 0 || wait > Self.week
    }

    /// One attempt of the app itself, noted before it starts so that nothing makes it try twice in an hour. The instance's
    /// list is read first (unless it just was): a phone taken off is not put back because its APNs token changed.
    private func attempt(listed: Bool) async {
        memory.triedAt = now()
        do {
            if !listed, let install = memory.install, !memory.isGone, try await !isHeld(install) { lose() }
            try await register()
        } catch {
            failed(error)
        }
    }

    /// A server without the list says nothing of it.
    private func isHeld(_ install: PushMemory.Install) async throws -> Bool {
        do {
            return try await ports.held().devices.contains { $0.id == install.id }
        } catch PlimailError.rejected("status404", _) {
            return true
        }
    }

    /// Kept at once: whatever happens next, the phone knows that it gets nothing.
    private func lose() {
        memory.isGone = true
        memory.lost += 1
    }

    private func check(_ install: PushMemory.Install) async {
        memory.triedAt = now()
        // No answer: the next look, an hour later at the earliest.
        guard let held = try? await ports.held() else { return }
        guard let mine = held.devices.first(where: { $0.id == install.id }) else {
            lose()
            return await attempt(listed: true)
        }
        // An older server does not say its key and its relay: nothing to compare then.
        if let vapid = held.vapidPublicKey, let relay = held.relayURL, relay != install.relay || install.vapid.map({ $0 != vapid }) ?? false {
            memory.isStale = true
            return await attempt(listed: true)
        }
        let used = max(mine.lastPushAt ?? .distantPast, install.registeredAt)
        // The relay forgets a registration nothing goes through: a quiet one is made again, which it takes for a use.
        if now().timeIntervalSince(used) > Self.quiet || mine.previews.map({ $0 != previews }) ?? false { return await attempt(listed: true) }
        if let pushed = mine.lastPushAt, pushed > install.registeredAt { memory.lost = 0 }
        memory.nextCheckAt = now().addingTimeInterval(Self.week)
        memory.checkedVersion = version
        memory.problem = nil
    }

    private func register() async throws {
        let config = try await ports.config()
        guard let relay = config.relayURL, let vapid = config.vapidPublicKey else { throw Refusal.notConfigured }
        let old = memory.install
        // Lost twice in a row: APNs itself may no longer know the token.
        guard let token = await ports.token(memory.lost >= 2 && memory.isGone) else { throw Refusal.noToken }
        // The instance no longer had this phone: the relay tells why. It gives a phone it still knows the registration it had: then
        // nobody found it dead, it was taken off on purpose. Asked as it was known, or what changed since would hide a removal.
        if memory.isGone, let old, old.apnsToken != token || old.relay != relay || (old.vapid ?? vapid) != vapid {
            do {
                let before = try await ports.enter(old.relay, old.apnsToken, old.vapid ?? vapid)
                if before.token == old.registration.token { throw Refusal.removedElsewhere }
                await ports.leave(old.relay, before, old.apnsToken)
            } catch where old.relay != relay && !(error is Refusal) {
                // That relay is no longer there: it says nothing.
            }
        }
        let entered = try await ports.enter(relay, token, vapid)
        if memory.isGone, let old, entered.token == old.registration.token { throw Refusal.removedElsewhere }
        let id: String
        do {
            id = try await ports.register(entered)
        } catch {
            // Of no use without the instance; the previous one, if any, is left as it was.
            if entered.token != old?.registration.token { await ports.leave(relay, entered, token) }
            throw error
        }
        let done = now()
        var next = PushMemory(
            install: .init(
                id: id, relay: relay, registration: entered, apnsToken: token, vapid: vapid, previews: previews, features: PushFeatures.supported,
                registeredAt: done))
        next.lost = memory.lost
        next.triedAt = memory.triedAt
        // One made again after a loss is looked at sooner.
        next.nextCheckAt = done.addingTimeInterval(memory.lost > 0 ? Self.day : Self.week)
        next.checkedVersion = version
        memory = next
        if let old {
            if old.id != id { await ports.unregister(old.id) }
            if old.registration.token != entered.token { await ports.leave(old.relay, old.registration, old.apnsToken) }
        }
    }

    private func failed(_ error: any Error) {
        switch error as? Refusal {
        case .removedElsewhere:
            var next = PushMemory()
            next.problem = .removed
            let old = memory.install
            memory = next
            if let old { Task { [ports] in await ports.leave(old.relay, old.registration, old.apnsToken) } }
        // A server without push, or a build without the entitlement, promised nothing.
        case .notConfigured where memory.install == nil, .noToken where memory.install == nil:
            memory.problem = nil
        default:
            if memory.install == nil || memory.isGone || memory.isStale { memory.problem = .notRegistered }
        }
    }
}
