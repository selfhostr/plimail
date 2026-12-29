import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatHomeTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try ChatCoding.decoder().decode(type, from: Data(json.utf8))
    }

    private func team(_ id: String, _ name: String = "x", unread: Int = 0, mentioned: Bool = false,
        notifications: ChatNotifications? = nil, hidden: Bool? = nil, bots: Bool? = nil) -> ChatConversation
    {
        ChatConversation(
            id: id, kind: .team, name: name, unread: unread, mentioned: mentioned, bots: bots,
            notifications: notifications, hidden: hidden)
    }

    private func direct(_ id: String, with member: ChatMember, hidden: Bool? = nil, unread: Int = 0) -> ChatConversation {
        ChatConversation(id: id, kind: .direct, name: member.name, peer: member, unread: unread, hidden: hidden)
    }

    private func room(_ id: String, hidden: Bool = false) -> ChatRoom { ChatRoom(id: id, name: id, hidden: hidden) }

    private func person(_ id: String, _ name: String, external: Bool? = nil) -> ChatMember {
        ChatMember(id: id, username: id, displayName: name, external: external)
    }

    // MARK: Decoding

    @Test func theChoicesDecodeAndAnOlderServerMeansEverythingOn() throws {
        let new = try decode(
            ChatConversation.self,
            #"{"id":"c","kind":"team","name":"n","peer":null,"unread":0,"mentioned":false,"lastReadSeq":"0","notifications":"none","hidden":true,"hasNew":true}"#
        )
        #expect(new.isMuted && new.isHidden && new.hasNew == true)
        let old = try decode(
            ChatConversation.self,
            #"{"id":"c","kind":"team","name":"n","peer":null,"unread":3,"mentioned":false,"lastReadSeq":"0"}"#)
        #expect(!old.isMuted && !old.isHidden && old.notificationChoice == .all && old.badgeCount == 3)
        let odd = try decode(
            ChatConversation.self,
            #"{"id":"c","kind":"team","name":"n","peer":null,"unread":1,"mentioned":false,"lastReadSeq":"0","notifications":"later"}"#
        )
        #expect(odd.notificationChoice == .all)
    }

    @Test func aRoomAndAMemberDecode() throws {
        let r = try decode(ChatRoom.self, #"{"id":"r","name":"R","hidden":true}"#)
        #expect(r.hidden)
        #expect(try decode(ChatRoom.self, #"{"id":"r","name":"R"}"#).hidden == false)
        let m = try decode(ChatMember.self, #"{"id":"u","username":"u","role":"member","online":false,"external":true}"#)
        #expect(m.isExternal)
        #expect(try decode(ChatMember.self, #"{"id":"u","username":"u","role":"member","online":false}"#).isExternal == false)
    }

    @Test func theSettingsRoundTripAsTheServerWritesThem() throws {
        let data = try JSONEncoder().encode(ChatNotifications.off)
        #expect(String(decoding: data, as: UTF8.self) == "\"none\"")
    }

    // MARK: The hidden section and the crossed bell

    @Test func hiddenConversationsAndRoomsLeaveTheListForTheHiddenSection() {
        let a = team("a"), b = team("b", hidden: true), c = team("c", notifications: .off)
        let ana = person("u1", "Ana")
        let dm = direct("d", with: ana, hidden: true)
        let home = ChatHomeList(
            conversations: [a, b, c, dm], rooms: [room("r1"), room("r2", hidden: true)], members: [ana], me: "me",
            order: ChatOrder())
        #expect(home.teams.map(\.id) == ["a", "c"])
        #expect(home.rooms.map(\.id) == ["r1"])
        #expect(home.hiddenConversations.map(\.id) == ["b", "d"])
        #expect(home.hiddenRooms.map(\.id) == ["r2"])
        #expect(home.hiddenCount == 3)
    }

    @Test func onlyNoneCrossesTheBell() {
        #expect(team("a", notifications: .off).isMuted)
        for choice in [ChatNotifications.all, .computer, .phone] { #expect(!team("a", notifications: choice).isMuted) }
        #expect(!team("a").isMuted)
    }

    @Test func aQuietConversationShowsADotWhenSomethingIsNew() {
        var c = team("a", notifications: .off)
        c.hasNew = true
        #expect(c.hasNewWhileQuiet)
        #expect(!team("a", notifications: .off).hasNewWhileQuiet)
        var visible = team("a", unread: 4)
        visible.hasNew = true
        #expect(!visible.hasNewWhileQuiet)
    }

    @Test func applyingAChoiceCountsNothingAndRemembersThatSomethingIsNew() {
        let busy = team("a", unread: 3, mentioned: true)
        let muted = busy.applying(notifications: .off)
        #expect(muted.unread == 0 && !muted.mentioned && muted.hasNew == true && muted.isMuted)
        let hidden = busy.applying(hidden: true)
        #expect(hidden.isHidden && hidden.unread == 0 && hidden.hasNew == true)
        // Only where it notifies changes: the counts stay.
        let phone = busy.applying(notifications: .phone)
        #expect(phone.unread == 3 && phone.mentioned && phone.hasNew == nil)
        // Showing it again changes nothing by itself: the server counts again.
        #expect(!hidden.applying(hidden: false).isHidden)
    }

    @Test func aMessageInAQuietConversationMovesTheDotNotTheCount() {
        var muted = team("a", notifications: .off)
        muted.countArrival()
        #expect(muted.unread == 0 && muted.hasNewWhileQuiet && muted.badgeCount == 0)
        muted.countRead()
        #expect(!muted.hasNewWhileQuiet)
        var hidden = team("b", hidden: true)
        hidden.countArrival()
        #expect(hidden.isHidden && hidden.unread == 0 && hidden.hasNewWhileQuiet)
        var phone = team("c", unread: 1, notifications: .computer)
        phone.countArrival()
        #expect(phone.unread == 2 && phone.badgeCount == 2)
        var bot = team("d", bots: true)
        bot.countArrival()
        #expect(bot.unread == 0)
    }

    @Test func aHiddenDirectMessageComesBackWithItsNextMessage() {
        var dm = direct("d", with: person("u1", "Ana"), hidden: true)
        dm.countArrival()
        #expect(!dm.isHidden && dm.badgeCount == 1)
    }

    // MARK: The badge

    @Test func theBadgeLeavesOutWhatIsMutedOrHidden() {
        let list = [
            team("a", unread: 2), team("b", unread: 5, notifications: .off), team("c", unread: 7, hidden: true),
            team("d", unread: 3, notifications: .phone), team("e", unread: 1, notifications: .computer),
        ]
        let total: Int = list.reduce(0) { $0 + $1.badgeCount }
        #expect(total == 6)
    }

    @Test func theBotChannelCountsOnlyItsMentions() {
        #expect(team("bot", unread: 4, bots: true).badgeCount == 0)
        #expect(team("bot", unread: 4, mentioned: true, bots: true).badgeCount == 4)
        #expect(team("bot", unread: 4, mentioned: true, notifications: .off, bots: true).badgeCount == 0)
    }

    // MARK: The personal order

    @Test func theOrderPutsTheListedFirstAndTheAbsentOnesAtTheEnd() {
        let items = [team("a"), team("b"), team("c"), team("d")]
        #expect(ChatOrder.sorted(items, by: ["c", "a"]).map(\.id) == ["c", "a", "b", "d"])
        // An id that is gone is skipped, a repeated one counts once, an empty order changes nothing.
        #expect(ChatOrder.sorted(items, by: ["zz", "d", "d", "b"]).map(\.id) == ["d", "b", "a", "c"])
        #expect(ChatOrder.sorted(items, by: []).map(\.id) == ["a", "b", "c", "d"])
    }

    @Test func theOrderIsReadFromTheirPreferencesAndAnythingOddIsLeftOut() {
        let prefs = #"{"timeFormat":"24h","chatOrder":{"teams":["a","a",3,"","b"],"rooms":"x"}}"#
        let order = ChatOrder(preferences: Data(prefs.utf8))
        #expect(order == ChatOrder(teams: ["a", "b"], rooms: []))
        #expect(ChatOrder(preferences: Data(#"{"timeFormat":"24h"}"#.utf8)) == ChatOrder())
        #expect(ChatOrder(preferences: Data(#"{"chatOrder":null}"#.utf8)) == ChatOrder())
        #expect(ChatOrder(preferences: Data("[1,2".utf8)) == ChatOrder())
        #expect(ChatOrder(preferences: nil) == ChatOrder())
        #expect(ChatOrder(preferences: Data(#"{"chatOrder":{"rooms":["r2","r1"]}}"#.utf8)).rooms == ["r2", "r1"])
    }

    @Test func theHomeListFollowsTheOrderOfTeamsAndRoomsAndKeepsHiddenOnesOut() {
        let home = ChatHomeList(
            conversations: [team("a"), team("b", hidden: true), team("c"), team("d")],
            rooms: [room("r1"), room("r2"), room("r3")], members: [], me: nil,
            order: ChatOrder(teams: ["d", "b", "a"], rooms: ["r3"]))
        #expect(home.teams.map(\.id) == ["d", "a", "c"])
        #expect(home.hiddenConversations.map(\.id) == ["b"])
        #expect(home.rooms.map(\.id) == ["r3", "r1", "r2"])
    }

    @Test func theBotChannelIsApartFromTheGroups() {
        var bots = team("bots", bots: true)
        let home = ChatHomeList(conversations: [bots, team("a")], rooms: [], members: [], me: nil, order: ChatOrder())
        #expect(home.teams.map(\.id) == ["a"])
        #expect(home.botChannel?.id == "bots")
        bots.hidden = true
        let without = ChatHomeList(conversations: [bots], rooms: [], members: [], me: nil, order: ChatOrder())
        #expect(without.botChannel == nil)
        #expect(without.hiddenConversations.map(\.id) == ["bots"])
    }

    @Test func onlyAConversationWithSomethingNewIsMarkedRead() {
        #expect(!team("a").holdsUnread)
        #expect(team("a", unread: 1).holdsUnread)
        var quiet = team("a", unread: 1).applying(notifications: .off)
        #expect(quiet.unread == 0 && quiet.holdsUnread)
        quiet.countRead()
        #expect(!quiet.holdsUnread)
        var new = team("a")
        new.isNew = true
        #expect(new.holdsUnread)
    }

    // MARK: Search

    @Test func theSearchFindsPeopleGroupsAndRoomsHiddenOnesIncluded() {
        let zoe = person("u1", "Zoé Favre"), ana = person("u2", "Ana")
        let plans = team("t1", "Zone sud", hidden: true)
        let home = ChatHomeList(
            conversations: [team("t2"), plans, direct("d", with: ana, hidden: true)], rooms: [room("r1")],
            members: [zoe, ana], me: nil, order: ChatOrder())
        let found = home.matching(" zo ")
        #expect(found.people.map(\.member.id) == ["u1"])
        #expect(found.teams.map(\.id) == ["t1"])
        #expect(found.rooms.isEmpty)
        #expect(found.hiddenCount == 0)
        // Accents and capitals do not count; a hidden direct message is found by its person.
        #expect(home.matching("ZOE").people.map(\.member.id) == ["u1"])
        #expect(home.matching("ana").people.first?.conversation?.id == "d")
        #expect(home.matching("  ") == home)
    }

    @Test func theSearchFindsABotByItsNameAndTheChannelFindsThemAll() {
        let bots = [ChatBot(id: "b1", name: "djsnake", prefix: "!"), ChatBot(id: "b2", name: "Veille", prefix: "?"),
            ChatBot(id: "b3", name: "old", prefix: "-", enabled: false)]
        let home = ChatHomeList(
            conversations: [team("c", "robots", bots: true)], rooms: [], members: [], me: nil, order: ChatOrder(), bots: bots)
        #expect(home.bots.map(\.id) == ["b1", "b2"])
        #expect(home.matching("snake").bots.map(\.id) == ["b1"] && home.matching("snake").botChannel?.id == "c")
        #expect(home.matching("robot").bots.count == 2)
        #expect(home.matching("zzz").botChannel == nil)
    }

    // MARK: People

    @Test func peopleListTheExistingConversationsFirstThenTheOthersByName() {
        let zoe = person("u1", "Zoé"), ana = person("u2", "Ana"), luc = person("u3", "Luc"), eve = person("u4", "Eve")
        let meMember = person("me", "Moi")
        // The conversations come most recent first: Luc's, then Zoé's.
        let conversations = [direct("d1", with: luc), team("t"), direct("d2", with: zoe)]
        let entries = ChatPeopleEntry.entries(
            members: [zoe, ana, meMember, luc, eve], conversations: conversations, me: "me")
        #expect(entries.map(\.member.id) == ["u3", "u1", "u2", "u4"])
        #expect(entries.map { $0.conversation?.id } == ["d1", "d2", nil, nil])
    }

    @Test func aHiddenDirectMessageIsAmongTheOthersAndKeepsItsConversation() {
        let ana = person("u1", "Ana"), bob = person("u2", "Bob")
        let entries = ChatPeopleEntry.entries(
            members: [bob, ana], conversations: [direct("d", with: bob, hidden: true)], me: "me")
        #expect(entries.map(\.member.id) == ["u1", "u2"])
        #expect(entries.last?.conversation?.isHidden == true)
    }

    @Test func aConversationWithSomeoneWhoLeftStaysListedFromItsPeer() {
        let gone = person("u9", "Gone"), ana = person("u1", "Ana")
        let entries = ChatPeopleEntry.entries(members: [ana], conversations: [direct("d", with: gone)], me: "me")
        #expect(entries.map(\.member.id) == ["u9", "u1"])
        #expect(entries.first?.conversation?.id == "d")
    }

    @Test func withNoMembersLoadedEveryDirectMessageIsStillThere() {
        let ana = person("u1", "Ana"), bob = person("u2", "Bob")
        let nobody = ChatConversation(id: "d3", kind: .direct, name: "Claire")
        let conversations = [direct("d1", with: ana, unread: 2), direct("d2", with: bob, unread: 1), nobody]
        let entries = ChatPeopleEntry.entries(members: [], conversations: conversations, me: "me")
        #expect(entries.map { $0.conversation?.id } == ["d1", "d2", "d3"])
        #expect(entries.last?.member.name == "Claire")
        #expect(Set(entries.map(\.id)).count == 3)
    }

    @Test func everyConversationThatCountsInTheBadgeIsReachable() {
        let ana = person("u1", "Ana"), gone = person("u9", "Gone")
        let conversations = [direct("d1", with: ana, unread: 3), direct("d2", with: gone, unread: 4)]
        for members in [[ChatMember](), [ana]] {
            let reachable = Set(
                ChatPeopleEntry.entries(members: members, conversations: conversations, me: "me").compactMap { $0.conversation?.id })
            for c in conversations where c.badgeCount > 0 { #expect(reachable.contains(c.id)) }
        }
    }

    @Test func namesAreComparedWithoutCaseOrAccentsAndTiesFallToTheUsername() {
        let a = ChatMember(id: "1", username: "zed", displayName: "Émile")
        let b = ChatMember(id: "2", username: "abe", displayName: "emile")
        let c = ChatMember(id: "3", username: "fay", displayName: "Eric")
        let ids = ChatPeopleEntry.entries(members: [c, a, b], conversations: [], me: nil).map(\.member.id)
        #expect(ids == ["2", "1", "3"])
    }

    @Test func anExternalUserIsListedAndMarkedWithoutBeingFiltered() {
        let ext = person("u1", "Claire", external: true), insider = person("u2", "Bob")
        let entries = ChatPeopleEntry.entries(members: [insider, ext], conversations: [], me: "me")
        #expect(entries.count == 2)
        #expect(entries.first { $0.member.id == "u1" }?.member.isExternal == true)
        #expect(entries.first { $0.member.id == "u2" }?.member.isExternal == false)
    }

    @Test func anExternalCallerCannotCreateGroupsButSeesEveryone() throws {
        let me = try decode(
            ChatMe.self,
            #"{"org":{"id":"o","name":"O"},"role":"member","userId":"me","unreadTotal":0,"features":{"createChannels":false},"createChannels":false}"#
        )
        #expect(me.createChannels == false)
        let members = [person("u1", "Ana"), person("u2", "Bob", external: true)]
        let home = ChatHomeList(conversations: [], rooms: [], members: members, me: "me", order: ChatOrder())
        #expect(home.people.count == 2)
    }

    @Test func aNewChannelHasADotAndNoCount() throws {
        let json =
            #"{"id":"c","kind":"team","name":"n","peer":null,"unread":0,"mentioned":false,"lastReadSeq":"0","isNew":true}"#
        var new = try ChatCoding.decoder().decode(ChatConversation.self, from: Data(json.utf8))
        #expect(new.showsNewChannelDot && new.badgeCount == 0)
        // The count wins.
        new.unread = 2
        #expect(!new.showsNewChannelDot && new.badgeCount == 2)
        // Absent from an older server.
        #expect(!ChatConversation(id: "c", kind: .team, name: "n").showsNewChannelDot)
        // Muted or hidden: no dot.
        new.unread = 0
        #expect(!new.applying(notifications: .off).showsNewChannelDot)
        #expect(!new.applying(hidden: true).showsNewChannelDot)
    }
}
