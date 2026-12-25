import Foundation
import Testing

@testable import PlimailKit

/// The instance, the relay and APNs as the keeper sees them.
@MainActor private final class World {
    let relayURL = URL(string: "https://relay.example.org")!
    var vapid = "vapid-1"
    /// What `push.listDevices` says of the server; false: an older one.
    var says = true
    var token = "apns-1"
    var freshToken = "apns-new"
    var devices: [PushHeld.Device] = []
    /// Relay registrations by APNs token and key.
    var relay: [String: String] = [:]
    var saved = PushMemory()
    var now = Date(timeIntervalSince1970: 1_800_000_000)
    var offline = false
    var relayIsDown = false
    var calls: [String] = []
    private var next = 0

    private func number() -> Int { next += 1; return next }

    func keeper(version: String = "0.1.37", previews: Bool = true) -> PushKeeper {
        PushKeeper(
            memory: saved, version: version, previews: previews,
            ports: PushPorts(
                held: {
                    self.calls.append("list")
                    if self.offline { throw URLError(.timedOut) }
                    return PushHeld(
                        devices: self.devices, vapidPublicKey: self.says ? self.vapid : nil, relayURL: self.says ? self.relayURL : nil)
                },
                config: {
                    if self.offline { throw URLError(.timedOut) }
                    return PushConfig(vapidPublicKey: self.vapid, relayURL: self.relayURL)
                },
                token: { fresh in
                    if fresh { self.token = self.freshToken }
                    return self.token
                },
                enter: { _, token, vapid in
                    self.calls.append("enter \(token)")
                    if self.relayIsDown { throw URLError(.timedOut) }
                    let key = "\(token)/\(vapid)"
                    let known = self.relay[key] ?? "r\(self.number())"
                    self.relay[key] = known
                    return RelayRegistration(endpoint: "https://relay.example.org/push/\(known)", token: known)
                },
                leave: { _, registration, _ in
                    self.calls.append("leave \(registration.token)")
                    self.relay = self.relay.filter { $0.value != registration.token }
                },
                register: { registration in
                    self.calls.append("register \(registration.token)")
                    let id = "d-\(registration.token)"
                    self.devices.removeAll { $0.id == id }
                    self.devices.append(.init(id: id, previews: previews))
                    return id
                },
                unregister: { id in
                    self.calls.append("unregister \(id)")
                    self.devices.removeAll { $0.id == id }
                },
                save: { self.saved = $0 }),
            now: { self.now })
    }

    /// Registered, then `days` later.
    func registered(daysAgo days: Double) async {
        await keeper().look()
        now += days * PushKeeper.day
        calls = []
    }
}

@MainActor @Suite struct PushKeeperTests {
    @Test func theFirstTimeItRegistersThenAsksNothingForAWeek() async {
        let world = World()
        await world.keeper().look()
        #expect(world.calls == ["enter apns-1", "register r1"] && world.saved.install?.id == "d-r1" && world.saved.problem == nil)
        await world.registered(daysAgo: 6)
        await world.keeper().look()
        #expect(world.calls.isEmpty)
        world.now += PushKeeper.day
        await world.keeper().look()
        #expect(world.calls == ["list"], "one question a week, and nothing more when it stands")
        await world.keeper(version: "0.1.38").look()
        #expect(world.calls == ["list"], "not twice in an hour")
        world.now += PushKeeper.hour
        await world.keeper(version: "0.1.38").look()
        #expect(world.calls == ["list", "list"], "once after an update")
    }

    /// The relay answered 410 to the instance, which deleted the install; the relay has forgotten the phone.
    @Test func aDeadRegistrationIsMadeAgain() async {
        let world = World()
        await world.registered(daysAgo: 8)
        world.devices = []
        world.relay = [:]
        await world.keeper().look()
        #expect(world.saved.install?.id == "d-r2" && !world.saved.isGone && world.saved.lost == 1)
        #expect(world.saved.nextCheckAt == world.now + PushKeeper.day, "looked at again a day later")
    }

    /// The session ended while the app was closed: the server dropped the install with it, the relay still knows the phone. What was
    /// kept would read as a phone taken off by the user, so a new sign-in starts from nothing.
    @Test func aNewSignInDoesNotInheritTheRegistrationOfTheOldOne() async throws {
        let world = World()
        await world.registered(daysAgo: 1)
        world.devices = []
        world.saved = PushMemory()
        await world.keeper().look()
        #expect(world.saved.install?.id == "d-r1" && world.saved.problem == nil && world.devices.count == 1)

        let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Plimail")
        let app = try String(contentsOf: folder.appendingPathComponent("AppModel.swift"), encoding: .utf8)
        let signedIn = try #require(app.components(separatedBy: "private func signedIn(_ user: User) async {").last)
        #expect(signedIn.components(separatedBy: "\n    }\n")[0].contains("PushCenter.shared.signedIn(client: client)"))
        let push = try String(contentsOf: folder.appendingPathComponent("Push.swift"), encoding: .utf8)
        let start = try #require(push.components(separatedBy: "func signedIn(client: PlimailClient) async {").last)
        #expect(start.components(separatedBy: "\n    }\n")[0].contains("forgetRegistration()"))
    }

    @Test func aPhoneTakenOffFromAnotherDeviceStaysOff() async throws {
        let world = World()
        await world.registered(daysAgo: 8)
        world.devices = []
        await world.keeper().look()
        #expect(world.devices.isEmpty && world.saved.problem == .removed && world.saved.install == nil)
        world.calls = []
        world.now += 30 * PushKeeper.day
        await world.keeper(version: "0.2.0").look()
        #expect(world.calls.isEmpty, "never by itself")
        try await world.keeper().ask()
        #expect(world.devices.count == 1 && world.saved.problem == nil, "the user asks")
    }

    /// The new token would get another registration from the relay, and hide the removal.
    @Test func aRemovalIsSeenThoughTheTokenOrTheKeyChanged() async {
        for change in [{ (w: World) in w.token = "apns-2" }, { w in w.vapid = "vapid-2" }] {
            let world = World()
            await world.registered(daysAgo: 8)
            world.devices = []
            change(world)
            await world.keeper().look()
            #expect(world.devices.isEmpty && world.saved.problem == .removed)
        }
    }

    @Test func aNewTokenRegistersAgainAndDropsTheOldInstall() async {
        let world = World()
        await world.registered(daysAgo: 1)
        world.token = "apns-2"
        await world.keeper().look()
        #expect(world.devices.map(\.id) == ["d-r2"] && world.calls.suffix(2) == ["unregister d-r1", "leave r1"])
    }

    /// The instance keeps an install it can no longer reach after its key changed.
    @Test func anotherKeyOfTheInstanceRegistersAgain() async {
        let world = World()
        await world.registered(daysAgo: 8)
        world.vapid = "vapid-2"
        await world.keeper().look()
        #expect(world.devices.map(\.id) == ["d-r2"] && world.saved.install?.vapid == "vapid-2")
    }

    @Test func anOlderServerThatDoesNotSayItsKeyIsLeftAlone() async {
        let world = World()
        world.says = false
        await world.registered(daysAgo: 8)
        await world.keeper().look()
        #expect(world.calls == ["list"] && world.saved.install?.id == "d-r1" && world.saved.problem == nil)
    }

    @Test func aMonthWithoutAPushRegistersAgain() async {
        let world = World()
        await world.registered(daysAgo: 31)
        await world.keeper().look()
        #expect(world.calls == ["list", "enter apns-1", "register r1"], "the same registration: a use for the relay")
        world.devices[0].lastPushAt = world.now + 20 * PushKeeper.day
        world.now += 31 * PushKeeper.day
        world.calls = []
        await world.keeper().look()
        #expect(world.calls == ["list"])
    }

    @Test func lostTwiceAsksForANewToken() async {
        let world = World()
        await world.registered(daysAgo: 8)
        for _ in 0..<2 {
            world.devices = []
            world.relay = [:]
            await world.keeper().look()
            world.now += 2 * PushKeeper.day
        }
        #expect(world.saved.install?.apnsToken == "apns-new" && world.saved.lost == 2)
    }

    @Test func offlineItKeepsWhatItHasAndTriesAnHourLater() async {
        let world = World()
        await world.registered(daysAgo: 8)
        world.offline = true
        await world.keeper().look()
        #expect(world.saved.install?.id == "d-r1" && world.saved.problem == nil)
        await world.keeper().look()
        #expect(world.calls == ["list"])
        world.now += PushKeeper.hour
        world.token = "apns-2"
        await world.keeper().look()
        #expect(world.saved.install?.id == "d-r1" && world.saved.problem == nil, "it still works as far as the phone knows")
    }

    @Test func aLossThatCannotBePutRightIsSaid() async throws {
        let world = World()
        await world.registered(daysAgo: 8)
        world.devices = []
        world.relay = [:]
        world.relayIsDown = true
        await world.keeper().look()
        #expect(world.saved.problem == .notRegistered && world.saved.isGone)
        world.relayIsDown = false
        try await world.keeper().ask()
        #expect(world.saved.problem == nil && world.devices.count == 1, "the button does not wait an hour")
    }

    /// Made by an earlier version, which kept neither the key nor the choices: made again once, the list read first.
    @Test func aRegistrationOfAnEarlierVersion() async {
        let world = World()
        await world.registered(daysAgo: 1)
        world.saved.install?.vapid = nil
        world.saved.install?.features = nil
        world.saved.install?.previews = nil
        world.saved.checkedVersion = nil
        world.saved.triedAt = nil
        await world.keeper().look()
        #expect(world.calls == ["list", "enter apns-1", "register r1"] && world.saved.install?.vapid == "vapid-1")
    }

    @Test func theListAsTheServerWritesIt() {
        let held = PushHeld(json: [
            "devices": [["id": "d1", "platform": "ios", "previews": false, "lastPushAt": "2026-12-02T08:14:00.000Z"], ["id": "d2", "lastPushAt": NSNull()]],
            "vapidPublicKey": "k", "relayUrl": "https://relay.example.org",
        ])
        #expect(held?.devices.map(\.id) == ["d1", "d2"] && held?.devices[0].lastPushAt != nil && held?.devices[1].lastPushAt == nil)
        #expect(held?.vapidPublicKey == "k" && held?.relayURL?.host() == "relay.example.org")
        let old = PushHeld(json: ["devices": [[String: Any]]()])
        #expect(old?.devices == [] && old?.vapidPublicKey == nil && old?.relayURL == nil)
        #expect(PushHeld(json: ["error": "x"]) == nil)
    }
}
