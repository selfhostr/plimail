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

    @Test func whatAnErrorSaysOfTheRequest() {
        #expect(ShareServerError(URLError(.notConnectedToInternet)) == .offline)
        #expect(ShareServerError(URLError(.timedOut)) == .lost)
        #expect(ShareServerError(URLError(.networkConnectionLost)) == .lost)
        #expect(ShareServerError(URLError(.cancelled)) == .lost)
        #expect(ShareServerError(PlimailError.rejected("status413", message: nil)) == .status(413))
        #expect(ShareServerError(PlimailError.rejected("response", message: nil)) == .lost)
        #expect(ShareServerError(PlimailError.unauthorized(nil)) == .signedOut)
        #expect(ShareServerError(ChatAPIError(status: 404, code: "chat_not_found")) == .status(404))
    }
}
