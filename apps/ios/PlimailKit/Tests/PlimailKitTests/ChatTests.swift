import Foundation
import Testing

@testable import PlimailKit

@Suite struct ChatTests {
    private func parse(_ json: String) -> LiveEvent? { LiveEvent.parse(Data(json.utf8)) }

    private static let messageJSON = """
        {"id":"m1","seq":"42","conversationId":"c1","authorId":"u2","authorName":"Camille","webhookId":null,
         "webhook":false,"text":"Bonjour","card":null,"mentions":[],"createdAt":"2026-12-17T09:30:00.000Z"}
        """

    @Test func conversationsDecodeWithAndWithoutAMessageDate() throws {
        let json = """
            {"conversations":[
              {"id":"c1","kind":"team","name":"general","peer":null,"unread":3,"mentioned":true,
               "lastMessageAt":"2026-12-17T09:30:00.000Z","lastReadSeq":"40"},
              {"id":"c2","kind":"direct","name":"Camille","peer":{"id":"u2","username":"camille","displayName":null,
               "role":"member","online":true},"unread":0,"mentioned":false,"lastMessageAt":null,"lastReadSeq":"0"}]}
            """
        struct Body: Decodable { var conversations: [ChatConversation] }
        let list = try ChatCoding.decoder().decode(Body.self, from: Data(json.utf8)).conversations
        #expect(list.count == 2)
        #expect(list[0].kind == .team && list[0].unread == 3 && list[0].mentioned)
        #expect(list[0].lastMessageAt != nil)
        #expect(list[1].kind == .direct && list[1].lastMessageAt == nil)
        #expect(list[1].peer?.name == "camille" && list[1].peer?.initial == "C")
    }

    @Test func meOfAUserWithoutOrganisation() throws {
        let me = try ChatCoding.decoder().decode(
            ChatMe.self, from: Data(#"{"org":null,"role":null,"userId":"u1"}"#.utf8))
        #expect(me.org == nil && me.userId == "u1")
    }

    @Test func aMessageFrameIsDecoded() throws {
        let event = parse(#"{"type":"chat","kind":"message","conversationId":"c1","message":\#(Self.messageJSON)}"#)
        guard case .chat(.message(let message))? = event else { Issue.record("not a message: \(String(describing: event))"); return }
        #expect(message.id == "m1" && message.text == "Bonjour" && message.order == 42)
    }

    @Test func readAndConversationsFrames() {
        #expect(parse(#"{"type":"chat","kind":"read","conversationId":"c1","seq":"9"}"#) == .chat(.read(conversationId: "c1", seq: "9")))
        #expect(parse(#"{"type":"chat","kind":"conversations"}"#) == .chat(.conversationsChanged))
        #expect(parse(#"{"type":"chat","kind":"typing"}"#) == nil)
    }

    private func message(_ n: Int, by author: String, at minutes: Double, webhook: Bool = false) -> ChatMessage {
        ChatMessage(
            id: "m\(n)", seq: String(n), conversationId: "c", authorId: webhook ? nil : author, authorName: author,
            webhook: webhook, text: "t\(n)", createdAt: Date(timeIntervalSince1970: 1_800_000_000 + minutes * 60))
    }

    @Test func consecutiveMessagesOfOneAuthorAreGrouped() {
        let rows = ChatThread.rows(
            [
                message(1, by: "a", at: 0), message(2, by: "a", at: 1), message(3, by: "b", at: 2),
                message(4, by: "a", at: 3), message(5, by: "a", at: 20),
            ], me: "a")
        #expect(rows.map(\.startsGroup) == [true, false, true, true, true])
        #expect(rows.map(\.showsTime) == [false, true, true, true, true])
        // Someone else's group shows the name; one's own never does.
        #expect(rows.map(\.showsAuthor) == [false, false, true, false, false])
        #expect(rows.map(\.isMine) == [true, true, false, true, true])
    }

    @Test func aNewDayStartsAGroupAndShowsItsHeader() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let rows = ChatThread.rows(
            [message(1, by: "b", at: 0), message(2, by: "b", at: 24 * 60 + 1)], me: nil, calendar: calendar)
        #expect(rows.map { $0.dayHeader != nil } == [true, true])
        #expect(rows[1].startsGroup)
    }

    @Test func webhooksAreNeverMine() {
        let rows = ChatThread.rows([message(1, by: "a", at: 0, webhook: true)], me: "a")
        #expect(rows[0].isMine == false && rows[0].showsAuthor)
    }

    @Test func mergingKeepsOrderAndDropsDoubles() {
        let merged = ChatThread.merged(
            [message(1, by: "a", at: 0), message(3, by: "a", at: 2)],
            with: [message(2, by: "b", at: 1), message(3, by: "a", at: 2)])
        #expect(merged.map(\.id) == ["m1", "m2", "m3"])
        #expect(ChatThread.isAfter("10", "9"))
    }

    // MARK: v2

    @Test func aV1MessageWithoutFilesReactionsOrGifsStillDecodes() throws {
        let message = try ChatCoding.decoder().decode(ChatMessage.self, from: Data(Self.messageJSON.utf8))
        #expect(message.attachments.isEmpty && message.reactions.isEmpty && message.gifs.isEmpty)
    }

    @Test func aV2MessageCarriesFilesReactionsAndGifLinks() throws {
        let json = """
            {"id":"m2","seq":"43","conversationId":"c1","authorId":"u2","authorName":"Camille","webhookId":null,
             "webhook":false,"text":"https://media.giphy.com/media/x/giphy.gif","card":null,"mentions":[],
             "createdAt":"2026-12-17T09:31:00.000Z",
             "attachments":[{"id":"a1","filename":"plan.png","contentType":"image/png","size":2048,"width":800,"height":400,
               "inline":true,"url":"/api/chat/conversations/c1/attachments/a1"},
              {"id":"a2","filename":"budget.pdf","contentType":"application/pdf","size":99000,"width":null,"height":null,
               "inline":false,"url":"/api/chat/conversations/c1/attachments/a2"}],
             "reactions":[{"emoji":"👍","count":2,"me":true},{"emoji":"🎉","count":1,"me":false}],
             "gifs":[{"url":"https://media.giphy.com/media/x/giphy.gif","src":"/api/chat/gifs/media?u=abc"}]}
            """
        let message = try ChatCoding.decoder().decode(ChatMessage.self, from: Data(json.utf8))
        #expect(message.attachments.count == 2)
        #expect(message.attachments[0].isImage && !message.attachments[0].isGIF && message.attachments[0].aspect == 2)
        #expect(!message.attachments[1].isImage && message.attachments[1].aspect == 4.0 / 3.0)
        #expect(message.reactions == [ChatReaction(emoji: "👍", count: 2, me: true), ChatReaction(emoji: "🎉", count: 1, me: false)])
        // A message that is only a GIF link shows the GIF, not the link.
        #expect(message.gifs.count == 1 && message.shownText == "")
    }

    @Test func aTextWithAGifLinkAmongWordsKeepsItsText() {
        let message = ChatMessage(
            id: "m", seq: "1", conversationId: "c", authorId: "a", authorName: "a", text: "regarde https://x/y.gif",
            createdAt: .now, gifs: [ChatGifLink(url: "https://x/y.gif", src: "/s")])
        #expect(message.shownText == "regarde https://x/y.gif")
    }

    @Test func meCarriesFeaturesAndTheUnreadTotalAndDefaultsOnAV1Server() throws {
        let v2 = try ChatCoding.decoder().decode(
            ChatMe.self,
            from: Data(
                #"{"org":{"id":"o","name":"Lac"},"role":"admin","userId":"u1","unreadTotal":7,"features":{"gifs":true,"maxAttachmentBytes":1000}}"#
                    .utf8))
        #expect(v2.isAdmin && v2.unreadTotal == 7 && v2.features == ChatFeatures(gifs: true, maxAttachmentBytes: 1000))
        let v1 = try ChatCoding.decoder().decode(ChatMe.self, from: Data(#"{"org":null,"role":null,"userId":"u1"}"#.utf8))
        #expect(!v1.isAdmin && v1.unreadTotal == 0 && v1.features.gifs == false)
    }

    @Test func aConversationCarriesItsLastMessage() throws {
        let json = """
            {"id":"c1","kind":"team","name":"general","peer":null,"unread":1,"mentioned":false,
             "lastMessageAt":"2026-12-17T09:30:00.000Z","lastReadSeq":"40",
             "lastMessage":{"seq":"41","authorId":"u2","authorName":"Camille","excerpt":"📎 plan.png","createdAt":"2026-12-17T09:30:00.000Z"}}
            """
        let c = try ChatCoding.decoder().decode(ChatConversation.self, from: Data(json.utf8))
        #expect(c.lastMessage?.excerpt == "📎 plan.png" && c.lastMessage?.authorName == "Camille")
        let none = try ChatCoding.decoder().decode(
            ChatConversation.self,
            from: Data(#"{"id":"c","kind":"team","name":"n","peer":null,"unread":0,"mentioned":false,"lastMessageAt":null,"lastReadSeq":"0","lastMessage":null}"#.utf8))
        #expect(none.lastMessage == nil)
    }

    @Test func theExcerptOfAMessageSaysItsFileOrItsGif() {
        func message(_ text: String, _ files: [ChatAttachment] = []) -> ChatMessage {
            ChatMessage(
                id: "m", seq: "1", conversationId: "c", authorId: "a", authorName: "a", text: text, createdAt: .now,
                attachments: files)
        }
        let png = ChatAttachment(id: "1", filename: "plan.png", contentType: "image/png", size: 1, inline: true, url: "/p")
        let gif = ChatAttachment(id: "2", filename: "x.gif", contentType: "image/gif", size: 1, inline: true, url: "/g")
        #expect(ChatLastMessage(message("  salut\n  toi ")).excerpt == "salut toi")
        #expect(ChatLastMessage(message("", [png])).excerpt == "📎 plan.png")
        #expect(ChatLastMessage(message("", [png, png])).excerpt == "📎 plan.png (+1)")
        #expect(ChatLastMessage(message("", [gif])).excerpt == "GIF")
        #expect(ChatLastMessage(message(String(repeating: "a", count: 300))).excerpt.count == 140)
    }

    @Test func reactionPresenceAndProfileFrames() {
        let reaction = parse(
            #"{"type":"chat","kind":"reaction","conversationId":"c1","messageId":"m1","reactions":[{"emoji":"👍","count":1,"me":true}]}"#)
        #expect(
            reaction == .chat(.reaction(conversationId: "c1", messageId: "m1", reactions: [ChatReaction(emoji: "👍", count: 1, me: true)])))
        #expect(
            parse(#"{"type":"chat","kind":"presence","presence":{"userId":"u2","status":"dnd","source":"calendar"}}"#)
                == .chat(.presence(ChatPresence(userId: "u2", status: .dnd, source: .calendar))))
        #expect(parse(#"{"type":"chat","kind":"profile","userId":"u2"}"#) == .chat(.profile(userId: "u2")))
        #expect(parse(#"{"type":"chat","kind":"presence"}"#) == nil)
    }

    @Test func presenceSettingsAndProfilesDecode() throws {
        let settings = try ChatCoding.decoder().decode(
            ChatPresenceSettings.self,
            from: Data(#"{"status":null,"calendarDnd":true,"effective":{"userId":"u1","status":"online","source":"auto"}}"#.utf8))
        #expect(settings.status == nil && settings.calendarDnd && settings.effective.status == .online)
        let profile = try JSONDecoder().decode(ChatProfile.self, from: Data(#"{"userId":"u1","photoUrl":null}"#.utf8))
        #expect(profile.photoUrl == nil)
    }

    @Test func displayNameBodyAlwaysCarriesTheKey() throws {
        func body(_ name: String?) throws -> [String: Any] {
            try #require(try JSONSerialization.jsonObject(with: PlimailClient.displayNameBody(name)) as? [String: Any])
        }
        #expect(try body("  Alex M. ")["displayName"] as? String == "Alex M.")
        #expect(try body("   ")["displayName"] is NSNull)
        #expect(try body(nil)["displayName"] is NSNull)
    }

    @Test func anUploadNameIsOneTheServerAccepts() {
        #expect(PlimailClient.uploadName("plan.png") == "plan.png")
        #expect(PlimailClient.uploadName("a/b\\c\nd.txt") == "a_b_c_d.txt")
        #expect(PlimailClient.uploadName("   ") == "file")
        let long = PlimailClient.uploadName(String(repeating: "é", count: 300) + ".pdf")
        #expect(long.utf16.count <= 200 && long.hasSuffix(".pdf"))
    }

    // MARK: Custom profile (chat-profile.md)

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try ChatCoding.decoder().decode(type, from: Data(json.utf8))
    }

    @Test func aMemberCarriesPhotoStatusCustomStatusAndJobTitle() throws {
        let member = try decode(
            ChatMember.self,
            """
            {"id":"u2","username":"camille","displayName":"Camille Roy","role":"member","online":true,
             "photoUrl":"/api/chat/photos/u2?v=3","status":"away","jobTitle":"Gérante",
             "customStatus":{"text":"En vacances","emoji":"🏖️","expiresAt":"2026-12-24T17:00:00.000Z"}}
            """)
        #expect(member.photoUrl == "/api/chat/photos/u2?v=3" && member.status == .away && member.jobTitle == "Gérante")
        #expect(member.customStatus?.line == "🏖️ En vacances")
        // An older server sends none of them.
        let older = try decode(ChatMember.self, #"{"id":"u3","username":"marc","displayName":null,"role":"member","online":false}"#)
        #expect(older.photoUrl == nil && older.status == nil && older.customStatus == nil && older.jobTitle == nil)
    }

    @Test func aCustomStatusIsHiddenFromItsEndOnAndNeverBeforeWithoutOne() throws {
        let end = Date(timeIntervalSince1970: 1_800_000_000)
        let status = ChatCustomStatus(text: "Déjeuner", emoji: "🍽️", expiresAt: end)
        #expect(status.isShown(at: end.addingTimeInterval(-1)))
        #expect(!status.isShown(at: end), "at expiresAt it is gone")
        #expect(status.shown(at: end.addingTimeInterval(60)) == nil)
        #expect(ChatCustomStatus(text: "Ici", emoji: nil).isShown(at: end.addingTimeInterval(86400 * 400)), "no end: until changed")
        #expect(ChatCustomStatus(text: "", emoji: "🏖️").line == "🏖️", "an emoji alone")
        #expect(!ChatCustomStatus(text: "", emoji: nil).isShown())
        let decoded = try decode(ChatCustomStatus.self, #"{"text":"","emoji":"","expiresAt":null}"#)
        #expect(decoded.emoji == nil && !decoded.isShown())
    }

    @Test func expiryChoicesEndWhereTheNamesSay() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Paris"))
        calendar.firstWeekday = 2
        // Wednesday 16 December 2026, 10:30 in Paris.
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 16, hour: 10, minute: 30)))
        func parts(_ date: Date?) -> DateComponents {
            calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date!)
        }
        #expect(ChatStatusExpiry.never.end(from: now, calendar: calendar) == nil)
        #expect(ChatStatusExpiry.oneHour.end(from: now, calendar: calendar) == now.addingTimeInterval(3600))
        let today = parts(ChatStatusExpiry.today.end(from: now, calendar: calendar))
        #expect(today.day == 16 && today.hour == 23 && today.minute == 59 && today.second == 59)
        let week = parts(ChatStatusExpiry.thisWeek.end(from: now, calendar: calendar))
        #expect(week.day == 20 || week.day == 21, "the end of the week: \(week)")
        let picked = try #require(calendar.date(from: DateComponents(year: 2027, month: 1, day: 3, hour: 8)))
        let day = parts(ChatStatusExpiry.date(picked).end(from: now, calendar: calendar))
        #expect(day.year == 2027 && day.month == 1 && day.day == 3 && day.hour == 23)
    }

    @Test func theProfileUpdateSendsOnlyWhatChangedAndNullClears() throws {
        func body(_ update: PlimailClient.ProfileUpdate) throws -> [String: Any] {
            try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(update)) as? [String: Any])
        }
        let end = Date(timeIntervalSince1970: 1_800_000_000)
        let set = try body(.init(customStatus: .some(ChatCustomStatus(text: "En vacances", emoji: "🏖️", expiresAt: end))))
        #expect(set.keys.contains("jobTitle") == false, "a field left out stays as it is")
        let status = try #require(set["customStatus"] as? [String: Any])
        #expect(status["text"] as? String == "En vacances" && status["emoji"] as? String == "🏖️")
        #expect((status["expiresAt"] as? String)?.hasSuffix("Z") == true)
        let open = try #require(try body(.init(customStatus: .some(ChatCustomStatus(text: "Ici", emoji: nil))))["customStatus"] as? [String: Any])
        #expect(open["emoji"] is NSNull && open["expiresAt"] is NSNull)
        let cleared = try body(.init(customStatus: .some(nil), jobTitle: .some(nil)))
        #expect(cleared["customStatus"] is NSNull && cleared["jobTitle"] is NSNull)
        #expect(try body(.init(jobTitle: .some("Gérant")))["jobTitle"] as? String == "Gérant")
    }

    @Test func everyCodeOfAChatRefusalHasItsOwnSentence() {
        let codes = [
            "chat_status_too_long", "chat_status_emoji_invalid", "chat_status_empty", "chat_status_expired",
            "chat_status_expiry_too_far", "chat_job_title_too_long", "chat_team_manager_required", "chat_admin_required",
            "chat_team_exists", "chat_not_author", "chat_message_webhook", "chat_message_deleted", "chat_message_empty",
            "chat_not_found", "rate_limited",
        ]
        let generic = ChatAPIError(status: 400, code: nil).text
        var seen = Set<String>()
        for code in codes {
            let text = ChatAPIError(status: 400, code: code).text
            #expect(text != generic, "\(code) has its own text")
            #expect(seen.insert(text).inserted || code == "chat_not_found", "\(code) is not a copy: \(text)")
        }
        #expect(ChatAPIError(status: 400, code: "chat_status_too_long").text.contains("100"))
        #expect(ChatAPIError(status: 400, code: "chat_job_title_too_long").text.contains("60"))
        // Without a code the status says it; the server's English text is never shown.
        #expect(ChatAPIError(status: 403, code: nil, message: "Forbidden").text.contains("droit"))
        #expect(!ChatAPIError(status: 400, code: nil, message: "Invalid body").text.contains("Invalid"))
    }

    // MARK: Open groups (chat.md#chatcreateteam)

    @Test func onlyACreatorOrAnAdminManagesAGroup() throws {
        let team = try decode(
            ChatConversation.self,
            #"{"id":"c1","kind":"team","name":"projet","peer":null,"unread":0,"mentioned":false,"lastMessageAt":null,"lastReadSeq":"0","createdBy":"u2"}"#)
        #expect(team.createdBy == "u2")
        #expect(team.canBeManaged(by: "u2", isAdmin: false), "its creator")
        #expect(team.canBeManaged(by: "u9", isAdmin: true), "an organisation admin")
        #expect(!team.canBeManaged(by: "u9", isAdmin: false), "another member")
        #expect(!team.canBeManaged(by: nil, isAdmin: false))
        let orphan = ChatConversation(id: "c2", kind: .team, name: "ancien", createdBy: nil)
        #expect(!orphan.canBeManaged(by: nil, isAdmin: false), "a creator who was deleted is nobody")
        #expect(orphan.canBeManaged(by: "u9", isAdmin: true))
        let direct = ChatConversation(id: "c3", kind: .direct, name: "Camille", createdBy: nil)
        #expect(!direct.canBeManaged(by: "u1", isAdmin: true), "a direct message has nothing to manage")
        let created = try decode(ChatTeam.self, #"{"id":"c1","name":"projet","memberIds":["u1","u2"],"createdBy":"u1"}"#)
        #expect(created.createdBy == "u1")
    }

    // MARK: Editing and deleting (chat.md v2.1)

    private static let editedJSON = """
        {"id":"m1","seq":"42","conversationId":"c1","authorId":"u2","authorName":"Camille","webhook":false,"text":"Corrigé",
         "createdAt":"2026-12-17T09:30:00.000Z","editedAt":"2026-12-17T09:31:00.000Z","deletedAt":null}
        """
    private static let deletedJSON = """
        {"id":"m1","seq":"42","conversationId":"c1","authorId":"u2","authorName":"Camille","webhook":false,"text":"",
         "createdAt":"2026-12-17T09:30:00.000Z","editedAt":null,"deletedAt":"2026-12-17T09:32:00.000Z"}
        """

    @Test func anEditedAndADeletedMessageDecode() throws {
        let edited = try decode(ChatMessage.self, Self.editedJSON)
        #expect(edited.isEdited && !edited.isDeleted && edited.text == "Corrigé")
        let deleted = try decode(ChatMessage.self, Self.deletedJSON)
        #expect(deleted.isDeleted && !deleted.isEdited && deleted.text.isEmpty)
        let plain = try decode(ChatMessage.self, Self.messageJSON)
        #expect(!plain.isEdited && !plain.isDeleted, "an older server sends neither field")
    }

    @Test func editAndDeleteFramesReplaceTheMessage() {
        let edit = parse(#"{"type":"chat","kind":"edit","conversationId":"c1","message":\#(Self.editedJSON)}"#)
        guard case .chat(.edit(let message))? = edit else { Issue.record("not an edit: \(String(describing: edit))"); return }
        #expect(message.id == "m1" && message.isEdited)
        let delete = parse(
            #"{"type":"chat","kind":"delete","conversationId":"c1","messageId":"m1","seq":"42","message":\#(Self.deletedJSON)}"#)
        guard case .chat(.delete(let gone))? = delete else { Issue.record("not a delete: \(String(describing: delete))"); return }
        #expect(gone.isDeleted && gone.seq == "42")
        // A frame without its message still tells the lists to read again.
        #expect(parse(#"{"type":"chat","kind":"edit","conversationId":"c1"}"#) == .chat(.conversationsChanged))
    }

    // MARK: Reaction names (chat.md v2.1)

    @Test func reactionNamesReadLikeTheWebTooltip() throws {
        let reaction = try decode(
            ChatReaction.self,
            #"{"emoji":"👍","count":5,"me":true,"users":[{"userId":"u2","name":"Claire"},{"userId":"u1","name":"Alex"},{"userId":"u3","name":"Julien"}]}"#)
        #expect(reaction.users.count == 3)
        #expect(reaction.names(me: "u1") == "Vous, Claire, Julien et 2 autres")
        #expect(reaction.names(me: nil) == "Claire, Alex, Julien et 2 autres")
        let two = ChatReaction(emoji: "🎉", count: 2, me: false, users: [.init(userId: "a", name: "Claire"), .init(userId: "b", name: "Julien")])
        #expect(two.names(me: "z") == "Claire et Julien")
        let one = ChatReaction(emoji: "🎉", count: 1, me: false, users: [.init(userId: "a", name: "Claire")])
        #expect(one.names(me: "z") == "Claire")
        #expect(ChatReaction(emoji: "🎉", count: 3, me: false).names(me: nil) == "3 personnes", "an older server names nobody")
        let older = try decode(ChatReaction.self, #"{"emoji":"👍","count":2,"me":false}"#)
        #expect(older.users.isEmpty)
    }

    @Test func aPageCarriesWhetherThereAreMessagesBeforeAndAfter() throws {
        let page = ChatPage(messages: [], hasMore: true, hasBefore: true, hasAfter: false)
        #expect(page.hasBefore == true && page.hasAfter == false)
    }
}
