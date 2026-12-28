import Foundation
import Testing

@testable import PlimailKit

@Suite struct BotsTests {
    private static let dj = ChatBot(
        id: "b1", name: "djsnake", prefix: "!",
        commands: [
            ChatBotCommand(name: "play", description: "Plays", usage: "<link or search>"),
            ChatBotCommand(name: "pause", description: "Pauses"), ChatBotCommand(name: "skip", description: "Skips"),
        ])
    private static let dice = ChatBot(
        id: "b2", name: "dice", prefix: "--", commands: [ChatBotCommand(name: "roll", description: "Rolls")])
    private static let off = ChatBot(
        id: "b3", name: "old", prefix: "?", commands: [ChatBotCommand(name: "help", description: "")], enabled: false)
    private let bots = [dj, dice, off]

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try ChatCoding.decoder().decode(type, from: Data(json.utf8))
    }

    @Test func aBotDecodesAndOptionalFieldsDefault() throws {
        let bot = try decode(
            ChatBot.self,
            #"{"id":"b1","name":"djsnake","prefix":"!","commands":[{"name":"play","description":"x","usage":"<q>"},{"nope":1}],"online":true,"enabled":true,"createdAt":"2026-12-22T10:00:00.000Z"}"#)
        #expect(bot.commands.map(\.name) == ["play"] && bot.online && bot.enabled)
        let bare = try decode(ChatBot.self, #"{"id":"b","name":"n","prefix":"!"}"#)
        #expect(bare.commands.isEmpty && !bare.online && bare.enabled)
    }

    @Test func anOlderServerSendsNoBotFields() throws {
        let conversation = try decode(
            ChatConversation.self,
            #"{"id":"c","kind":"team","name":"general","unread":0,"mentioned":false,"lastMessageAt":null,"lastReadSeq":"0","lastMessage":null}"#)
        #expect(!conversation.isBotChannel)
        let channel = try decode(
            ChatConversation.self,
            #"{"id":"c","kind":"team","name":"bots","unread":0,"mentioned":false,"lastMessageAt":null,"lastReadSeq":"0","lastMessage":null,"bots":true}"#)
        #expect(channel.isBotChannel)
        let message = try decode(
            ChatMessage.self,
            #"{"id":"m","seq":"1","conversationId":"c","authorId":null,"authorName":"djsnake","text":"x","createdAt":"2026-12-22T10:00:00Z","botId":"b1"}"#)
        #expect(message.isBot && !message.webhook)
        let person = try decode(
            ChatMessage.self,
            #"{"id":"m","seq":"1","conversationId":"c","authorId":"u","authorName":"A","text":"x","createdAt":"2026-12-22T10:00:00Z"}"#)
        #expect(!person.isBot)
    }

    @Test func theSocketSaysBotsChanged() {
        #expect(ChatEvent.parse(["type": "chat", "kind": "bots"]) == .botsChanged)
        #expect(ChatEvent.parse(["type": "chat", "kind": "nothing-known"]) == nil)
    }

    @Test func aKnownCommandIsFoundInAnyCase() {
        #expect(ChatBotRules.command(in: "!play https://x.test/a", bots: bots)?.command.name == "play")
        #expect(ChatBotRules.command(in: "  !PLAY", bots: bots)?.bot.id == "b1")
        #expect(ChatBotRules.command(in: "--roll 2d6", bots: bots)?.bot.id == "b2")
    }

    @Test func otherTextIsNoCommand() {
        #expect(ChatBotRules.command(in: "!unknown", bots: bots) == nil)
        #expect(ChatBotRules.command(in: "salut !play", bots: bots) == nil)
        #expect(ChatBotRules.command(in: "!", bots: bots) == nil)
        #expect(ChatBotRules.command(in: "!playlist", bots: bots) == nil)
        #expect(ChatBotRules.command(in: "", bots: bots) == nil)
        // A disabled bot answers nothing: its commands are not held back.
        #expect(ChatBotRules.command(in: "?help", bots: bots) == nil)
        #expect(ChatBotRules.command(in: "!play", bots: []) == nil)
    }

    @Test func theLongerPrefixWins() {
        let dash = ChatBot(id: "d1", name: "dash", prefix: "-", commands: [ChatBotCommand(name: "-roll")])
        let match = ChatBotRules.command(in: "--roll", bots: [dash, Self.dice])
        #expect(match?.bot.id == "b2")
    }

    @Test func theCompletionListsCommandsOfAPrefix() {
        let all = ChatBotRules.suggestions(for: "!", bots: bots)
        #expect(all.map(\.token) == ["!play", "!pause", "!skip"])
        #expect(all[0].insertion == "!play " && all[0].title == "!play <link or search>")
        #expect(ChatBotRules.suggestions(for: "!pa", bots: bots).map(\.token) == ["!pause"])
        #expect(ChatBotRules.suggestions(for: "!P", bots: bots).map(\.token) == ["!play", "!pause"])
        // The start of a longer prefix lists that bot.
        #expect(ChatBotRules.suggestions(for: "-", bots: bots).map(\.token) == ["--roll"])
    }

    @Test func theCompletionStaysQuietWhenItShould() {
        #expect(ChatBotRules.suggestions(for: "", bots: bots).isEmpty)
        #expect(ChatBotRules.suggestions(for: "salut", bots: bots).isEmpty)
        #expect(ChatBotRules.suggestions(for: "!play x", bots: bots).isEmpty)
        #expect(ChatBotRules.suggestions(for: "!skip", bots: bots).isEmpty)
        #expect(ChatBotRules.suggestions(for: "!zzz", bots: bots).isEmpty)
        #expect(ChatBotRules.suggestions(for: "?", bots: bots).isEmpty)
    }

    @Test func theCompletionIsShort() {
        let many = ChatBot(
            id: "m", name: "many", prefix: "+", commands: (0..<20).map { ChatBotCommand(name: "c\($0)") })
        #expect(ChatBotRules.suggestions(for: "+", bots: [many]).count == ChatBotRules.suggestionLimit)
    }

    @Test func aBotTileShowsItsStatus() throws {
        let room = try decode(
            ChatRoomParticipant.self,
            #"{"identity":"bot:1","kind":"bot","userId":null,"name":"DJ","joinedAt":"x","muted":false,"sharingScreen":false,"status":{"text":"Song - Artist","url":"https://music.test/a?b=1"}}"#)
        #expect(room.status?.text == "Song - Artist" && room.status?.link?.host == "music.test")
        let none = try decode(
            ChatRoomParticipant.self, #"{"identity":"u","name":"A","status":null}"#)
        #expect(none.status == nil)
        let broken = try decode(ChatRoomParticipant.self, #"{"identity":"u","name":"A","status":{"nope":1}}"#)
        #expect(broken.status == nil)
    }

    @Test func onlyAnHttpsLinkOpens() {
        #expect(ChatBotStatus(text: "t", url: "http://x.test").link == nil)
        #expect(ChatBotStatus(text: "t", url: "javascript:alert(1)").link == nil)
        #expect(ChatBotStatus(text: "t", url: "https://").link == nil)
        #expect(ChatBotStatus(text: "t", url: nil).link == nil)
        #expect(ChatBotStatus(text: "t", url: "HTTPS://x.test/a").link != nil)
    }
}
