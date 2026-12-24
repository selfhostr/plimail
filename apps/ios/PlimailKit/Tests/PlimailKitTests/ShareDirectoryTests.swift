import Foundation
import PlimailShare
import Testing

@testable import PlimailKit

@Suite struct ShareDirectoryTests {
    private let camille = ChatMember(id: "u2", username: "camille", displayName: "Camille Roy")
    private var conversations: [ChatConversation] {
        [
            ChatConversation(id: "c1", kind: .team, name: "general", lastMessageAt: Date(timeIntervalSince1970: 10)),
            ChatConversation(id: "c2", kind: .direct, name: "Camille Roy", peer: camille, lastMessageAt: Date(timeIntervalSince1970: 20)),
            ChatConversation(id: "c3", kind: .team, name: "vieux", hidden: true),
            ChatConversation(id: "c4", kind: .direct, name: "Alex", peer: ChatMember(id: "u3", username: "alex"), hidden: true),
        ]
    }
    private func directory(_ lock: LockSettings?) -> ShareDirectory {
        ShareDirectory(
            owner: "o", lock: lock, me: ChatMe(org: ChatOrg(id: "o", name: "Lac"), role: "member", userId: "me"),
            conversations: conversations,
            members: [camille, ChatMember(id: "u3", username: "alex"), ChatMember(id: "u4", username: "bea"), ChatMember(id: "me", username: "moi")])
    }

    /// A guest may take a colleague's name: the list of the share sheet says who is outside the organisation.
    @Test func anExternalPersonIsMarked() throws {
        let guest = ChatMember(id: "u9", username: "guest", displayName: "Camille Roy", external: true)
        let places = ShareDirectory(
            owner: "o", lock: LockSettings(hasPin: false, minutes: 20), me: ChatMe(org: ChatOrg(id: "o", name: "Lac"), role: "member", userId: "me"),
            conversations: [], members: [camille, guest]
        ).places
        #expect(places.filter { $0.isExternal == true }.map(\.alias) == ["guest"])
        // One written by the version before reads as before.
        let old = #"{"destination":{"mail":{}},"name":"n","isPerson":false,"isHidden":false}"#
        let place = try? JSONDecoder().decode(ShareDirectory.Place.self, from: Data(old.utf8))
        #expect(place == nil || place?.isExternal == nil)
    }

    @Test func everyChannelAndPersonButTheUser() {
        let places = directory(LockSettings(hasPin: false, minutes: 20)).places
        #expect(places.map(\.name) == ["Camille Roy", "general", "alex", "bea", "vieux"])
        // A hidden direct message is opened again through its person, as the server does.
        #expect(places.map(\.destination) == [.conversation("c2"), .conversation("c1"), .person("u3"), .person("u4"), .conversation("c3")])
        #expect(places.last?.isHidden == true)
    }

    @Test func noNameWithTheLockOrWhileItIsUnknown() {
        for lock in [nil, LockSettings(hasPin: true, minutes: 0)] {
            let locked = directory(lock)
            #expect(locked.isLocked && locked.places.isEmpty && locked.hasChat && locked.maxFileBytes == 25 << 20)
        }
    }
}
