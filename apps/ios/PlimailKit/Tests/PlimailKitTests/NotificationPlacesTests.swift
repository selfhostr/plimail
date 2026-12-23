import Foundation
import Testing

@testable import PlimailKit

@Suite struct NotificationPlacesTests {
    private func accounts(_ json: String) -> [AccountNotification] { AccountNotification.list(from: Data(json.utf8)) }

    private func team(_ id: String, _ choice: ChatNotifications?, hidden: Bool? = nil) -> ChatConversation {
        ChatConversation(id: id, kind: .team, name: id, notifications: choice, hidden: hidden)
    }

    // MARK: Two switches

    @Test(arguments: ChatNotifications.allCases)
    func twoSwitchesMakeTheChoiceAndBack(choice: ChatNotifications) {
        #expect(ChatNotifications(computer: choice.computer, phone: choice.phone) == choice)
    }

    @Test func thePhoneSwitchLeavesTheComputerAlone() {
        #expect(ChatNotifications.all.setting(phone: false) == .computer)
        #expect(ChatNotifications.computer.setting(phone: true) == .all)
        #expect(ChatNotifications.off.setting(phone: true) == .phone)
        #expect(ChatNotifications.phone.setting(phone: false) == .off)
        #expect(ChatNotifications.computer.setting(phone: false) == .computer)
    }

    @Test func theComputerSwitchLeavesThePhoneAlone() {
        #expect(ChatNotifications.all.setting(computer: false) == .phone)
        #expect(ChatNotifications.phone.setting(computer: true) == .all)
        #expect(ChatNotifications.off.setting(computer: true) == .computer)
    }

    // MARK: Accounts

    @Test func theAccountsReadTheirPlaces() {
        let list = accounts(
            #"[{"id":"a","notifications":"phone","notifications_muted":false},{"id":"b","notifications":"none","notifications_muted":true},{"id":"c","notifications":"all"}]"#
        )
        #expect(list.map(\.choice) == [.phone, .off, .all])
        #expect(list.allSatisfy { $0.knowsPlaces })
    }

    @Test func anOlderServerKnowsOnAndOffOnly() {
        let list = accounts(#"[{"id":"a","notifications_muted":true},{"id":"b","notifications_muted":false},{"id":"c"}]"#)
        #expect(list.map(\.choice) == [.off, .all, .all])
        #expect(list.allSatisfy { !$0.knowsPlaces })
    }

    @Test func aPlaceFromTheFutureFallsBackToTheSwitch() {
        let list = accounts(#"[{"id":"a","notifications":"later","notifications_muted":true}]"#)
        #expect(list.first?.choice == .off && list.first?.knowsPlaces == false)
    }

    @Test func junkGivesNoAccount() {
        #expect(accounts("nope").isEmpty)
        #expect(accounts(#"[{"name":"x"},{"id":""}]"#).isEmpty)
    }

    @Test func turningThePhoneOffKeepsTheComputerWhateverThePhoneSawBefore() {
        // The phone showed `all`; meanwhile the computer was turned off. The write is made from what the server holds now.
        let fresh = AccountNotification(id: "a", choice: .phone, knowsPlaces: true)
        #expect(fresh.change(phone: false)?.notifications == "none")
        let both = AccountNotification(id: "a", choice: .all, knowsPlaces: true)
        #expect(both.change(phone: false)?.notifications == "computer")
        #expect(both.change(computer: false)?.notifications == "phone")
    }

    @Test func aWriteCarriesOneKeyAndNothingWhenNothingChanges() throws {
        let account = AccountNotification(id: "a", choice: .computer, knowsPlaces: true)
        #expect(account.change(computer: true) == nil)
        let body = try #require(account.change(phone: true))
        let json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        #expect(json.count == 1 && json["notifications"] as? String == "all")
    }

    @Test func anOlderServerGetsTodaysSwitch() throws {
        let on = AccountNotification(id: "a", choice: .all, knowsPlaces: false)
        let body = try #require(on.change(phone: false))
        let json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        #expect(json.count == 1 && json["notifications_muted"] as? Bool == true)
        #expect(on.change(phone: true) == nil)
        let off = AccountNotification(id: "a", choice: .off, knowsPlaces: false)
        #expect(off.change(computer: true)?.notificationsMuted == false)
    }

    // MARK: The default of the Messagerie

    @Test func theDefaultComesFromThePreferences() {
        func usual(_ json: String?) -> ChatNotifications {
            ChatNotificationSources.usual(preferences: json.map { Data($0.utf8) })
        }
        #expect(usual(#"{"chatNotifications":"phone"}"#) == .phone)
        #expect(usual(#"{"chatNotifications":"none"}"#) == .off)
        #expect(usual(#"{"chatNotifications":null}"#) == .all)
        #expect(usual(#"{"chatNotifications":"later"}"#) == .all)
        #expect(usual("{}") == .all)
        #expect(usual("[") == .all)
        #expect(usual(nil) == .all)
    }

    @Test func aConversationFollowsTheDefaultWhenItsChoiceIsTheDefault() {
        #expect(team("a", nil).followsDefault(.all))
        #expect(team("a", .phone).followsDefault(.phone))
        #expect(!team("a", .all).followsDefault(.phone))
    }

    @Test func theExceptionsAreTheConversationsThatDifferAndTheOnesJustTouched() {
        let list = [team("a", .phone), team("b", .computer), team("c", .off, hidden: true), team("d", nil)]
        #expect(ChatNotificationSources.exceptions(list, usual: .phone).map(\.id) == ["b", "d"])
        #expect(ChatNotificationSources.exceptions(list, usual: .phone, touched: ["a", "c"]).map(\.id) == ["a", "b", "d"])
        #expect(ChatNotificationSources.exceptions(list, usual: .all).map(\.id) == ["a", "b"])
    }

    @Test func changingTheDefaultMovesTheConversationsThatFollowIt() {
        // Applied at once on the phone as the server will: a conversation that follows it turns quiet and counts nothing.
        var followers = ChatConversation(id: "a", kind: .team, name: "a", unread: 4, notifications: .all)
        followers = followers.applying(notifications: .off)
        #expect(followers.badgeCount == 0 && followers.hasNew == true)
    }
}

extension NotificationPlacesTests {
    @Test func theAccountShowsWhatTheWriteWillMake() {
        let both = AccountNotification(id: "a", choice: .all, knowsPlaces: true)
        #expect(both.applying(phone: false).choice == .computer)
        #expect(both.applying(computer: false).choice == .phone)
        #expect(both.applying().choice == .all)
        let old = AccountNotification(id: "a", choice: .all, knowsPlaces: false)
        #expect(old.applying(phone: false).choice == .off && !old.applying(phone: false).knowsPlaces)
        #expect(AccountNotification(id: "a", choice: .off, knowsPlaces: false).applying(phone: true).choice == .all)
    }
}

// MARK: Whether the server has the default

extension NotificationPlacesTests {
    @Test func onlyAStoredDefaultOrTheAccountsPlacesTellThatTheServerHasIt() {
        let new = accounts(#"[{"id":"a","notifications":"all"}]"#)
        let old = accounts(#"[{"id":"a","notifications_muted":false}]"#)
        let none = Data("{}".utf8)
        let stored = Data(#"{"chatNotifications":"none"}"#.utf8)
        #expect(ChatNotificationSources.knowsUsual(preferences: none, accounts: new) == true)
        // An older server says « ok » to the preference and drops it.
        #expect(ChatNotificationSources.knowsUsual(preferences: none, accounts: old) == false)
        #expect(ChatNotificationSources.knowsUsual(preferences: stored, accounts: []) == true)
        // Nothing chosen, no mail account: nothing says.
        #expect(ChatNotificationSources.knowsUsual(preferences: none, accounts: []) == nil)
        #expect(!ChatNotificationSources.hasUsual(preferences: Data(#"{"chatNotifications":null}"#.utf8)))
        #expect(!ChatNotificationSources.hasUsual(preferences: nil))
    }

    // MARK: A refusal

    @Test func aRefusedMuteComesBackWithItsCount() {
        let before = ChatConversation(id: "a", kind: .team, name: "a", unread: 4, notifications: .computer)
        let quiet = before.applying(notifications: .off)
        #expect(quiet.badgeCount == 0)
        let back = quiet.restoringChoices(of: before)
        #expect(back.notificationChoice == .computer && back.badgeCount == 4 && !back.isMuted)
        // Read meanwhile while it stayed loud: the old count does not come back.
        var read = before.applying(notifications: .all)
        read.countRead()
        #expect(read.restoringChoices(of: before).unread == 0)
        #expect(before.applying(hidden: true).restoringChoices(of: before).isHidden == false)
    }
}

// MARK: Two quick taps

@MainActor @Suite struct ChoiceQueueTests {
    @MainActor private final class Server {
        var held = ChatNotifications.all
        var writes: [ChatNotifications] = []
        /// Reads, takes its time, then writes: two at once would lose one.
        func set(phone: Bool? = nil, computer: Bool? = nil) async {
            let current = held
            for _ in 0..<5 { await Task.yield() }
            held = ChatNotifications(computer: computer ?? current.computer, phone: phone ?? current.phone)
            writes.append(held)
        }
    }

    @Test func theSecondTapStartsFromWhatTheFirstOneWrote() async {
        let (queue, server) = (ChoiceQueue(), Server())
        let first = Task { await queue.run { await server.set(phone: false) } }
        let second = Task { await queue.run { await server.set(computer: false) } }
        _ = await (first.value, second.value)
        #expect(server.writes.count == 2 && server.held == .off)
        #expect(queue.pending == 0)
    }

    @Test func aRefusalDoesNotStopTheNextWrite() async {
        let (queue, server) = (ChoiceQueue(), Server())
        let first = Task { await queue.run { throw PlimailError.rejected("status500", message: nil) } }
        let second = Task { await queue.run { await server.set(phone: false) } }
        #expect(await first.value as? PlimailError == .rejected("status500", message: nil))
        #expect(await second.value == nil)
        #expect(server.held == .computer)
    }
}
