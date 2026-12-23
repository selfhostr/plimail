import Foundation
import Testing

@testable import PlimailKit

@Suite("chat.me createChannels")
struct ChatMeCreateChannelsTests {
    private func decode(_ json: String) throws -> ChatMe {
        try JSONDecoder().decode(ChatMe.self, from: Data(json.utf8))
    }

    @Test func absentMeansAllowed() throws {
        #expect(try decode(#"{"userId":"u1","role":"member"}"#).createChannels)
    }

    @Test func falseIsRead() throws {
        #expect(try decode(#"{"userId":"u1","createChannels":false}"#).createChannels == false)
        #expect(try decode(#"{"userId":"u1","createChannels":true}"#).createChannels)
    }
}
