import Foundation

/// The switches of `MockServer/server.mjs` (`GET /__mock/...`), outside the app: a fresh start for each test, and the
/// network cut of the offline test.
enum MockServerControl {
    /// Where the workflow started the mock API.
    static var url: String {
        ProcessInfo.processInfo.environment["PLIMAIL_MOCK_URL"] ?? "http://localhost:8787"
    }

    /// Back to the fixtures, with no device token, no pairing and the network on: what an earlier test answered,
    /// imported or muted does not reach the next one. Every test class calls it in `setUp`.
    static func reset() -> Bool { call("reset") }

    /// A server that accepts the connection and never answers (`true`), or answers again.
    static func setSilent(_ silent: Bool) -> Bool { call("silent?on=\(silent ? 1 : 0)") }

    /// What the phone asked for ahead of any opening: `prefetched` (bodies read with `prefetch=1`), `attachments`, `reads`.
    static func keptLog() -> [String: [String]] {
        (get("kept-log") as? [String: [String]]) ?? [:]
    }

    /// A captive Wi-Fi's page answers every API request: `redirect` (to another host), `html200`, `html401`; "" lifts it.
    static func setCaptive(_ mode: String) -> Bool { call("captive?mode=\(mode)") }

    /// Whether the phone followed the redirect to the sign-in page, and with a credential.
    static func portalLog() -> (hits: Int, withCredentials: Int) {
        let log = get("portal-log")
        return (log?["hits"] as? Int ?? -1, log?["withCredentials"] as? Int ?? -1)
    }

    /// Every API answer comes `ms` milliseconds late (0: at once).
    static func setSlow(ms: Int) -> Bool { call("slow?ms=\(ms)") }

    /// Cuts (`false`) or restores the network: every request but these switches loses its connection.
    static func setOnline(_ online: Bool) -> Bool { call(online ? "online" : "offline") }

    /// A loaded account for the scrolling measure: `count` events from `before` days ago to two years ahead.
    static func loadAgenda(_ count: Int, before: Int = 60) -> Bool { call("agenda?load=\(count)&before=\(before)") }

    /// Another device changed the address books: Nadia Keller is now Nadia Morand, Paul Durand is gone, Zoé Blanc is new.
    static func changeAddressBooks() -> Bool { call("address-books") }

    /// How many invitations wait and how many reminders fall in the next 24 hours, whatever the time of day.
    static func setAgenda(invitations: Int? = nil, reminders: Int? = nil) -> Bool {
        var query: [String] = []
        if let invitations { query.append("invitations=\(invitations)") }
        if let reminders { query.append("reminders=\(reminders)") }
        return call("agenda?" + query.joined(separator: "&"))
    }

    /// Folders inside folders in the first account (until the next `reset`).
    static func addFolderTree() -> Bool { call("folders?tree=1") }

    /// Takes the user out of the chat's organisation (until the next `reset`).
    static func leaveChatOrganisation() -> Bool { call("chat?org=none") }

    /// Makes the user an organisation `admin` or a plain `member` (a member cannot create groups).
    static func setChatRole(_ role: String) -> Bool { call("chat?role=\(role)") }

    /// `chat.me` says `createChannels: false` (an external user) or says nothing (allowed).
    static func setChatCreateChannels(_ on: Bool) -> Bool { call("chat?createChannels=\(on ? "on" : "off")") }

    /// Two webhooks in "general", each with a message: "CI" (made by the user) and "Alertes" (made by someone else).
    static func addChatWebhooks() -> Bool { call("chat?hooks=1") }

    /// A posts channel "annonces": a post of the user, Camille's with two replies, and two of webhooks ("CI", made by the
    /// user, with Markdown; "Alertes", someone else's).
    static func addChatPosts() -> Bool { call("chat?posts=1") }

    /// The same, and « Lien à vérifier », whose link shows another address than the one it opens.
    static func addMisleadingLink() -> Bool { call("chat?posts=link") }

    /// In "general": a question, the user's answer to it, an old quote written in a text, and an answer to a deleted message.
    /// `replies=old` is a server before replies (no `replyTo` field).
    static func addChatReplies() -> Bool { call("chat?replies=1") }
    static func setChatRepliesOld() -> Bool { call("chat?replies=old") }

    /// Three link cards in "general": a large picture and a small icon (the user's own messages), a video (Camille's).
    static func addChatLinkPreviews() -> Bool { call("chat?previews=1") }

    /// Every attachment and image download answers with this HTTP status (0: with the file).
    static func setFileStatus(_ status: Int) -> Bool { call("files?status=\(status)") }

    /// Turns the server's GIF search on or off.
    static func setChatGifs(_ on: Bool) -> Bool { call("chat?gifs=\(on ? "on" : "off")") }

    /// How the mock answers voice notes: `old` (a server before v2.2: no voice, no `voiceTranscription`), `off` (no
    /// transcription service), `fail` (the provider fails), `aiquota` (a summary is refused), `hold` (stay pending), `on`.
    static func setVoice(_ mode: String) -> Bool { call("chat?voice=\(mode)") }

    /// Fourteen more salons, so that the list of conversations scrolls.
    static func addManyChatSalons() -> Bool { call("chat?many=1") }

    /// Takes those salons away again: the list gets short.
    static func removeManyChatSalons() -> Bool { call("chat?many=0") }

    /// Thirty more contacts, so that their list scrolls.
    static func addManyContacts() -> Bool { call("contacts?many=1") }

    /// Gives the user a chat photo.
    static func giveMeAChatPhoto() -> Bool { call("chat?photo=me") }

    /// Four notes of Camille in the salon: long and short transcriptions, a failed one, a pending one.
    static func seedVoiceNotes() -> Bool { call("chat?seedVoice=1") }

    /// Transcribes the notes still pending and tells the WebSocket.
    static func resolveVoice() -> Bool { call("chat?resolve=1") }

    /// What the mock received for voice notes: `durationMs`, `bytes`, the number of waveform `bars` and the sniffed `type`.
    static func voiceUploads() -> [[String: Any]] {
        get("chat")?["voiceUploads"] as? [[String: Any]] ?? []
    }


    /// Voice rooms exist on the server (`features.rooms`): "Café", "Réunion" (members, at most 3), "Privé" (a lock for the
    /// user) and "Plein" (two of two). Without this call the server has none and the chat looks as it always did.
    static func enableRooms() -> Bool { call("chat?rooms=on") }

    /// The accounts, the chat's default and its conversations carry a choice for the computer and the phone apart (a newer
    /// server); without this call they do not (an older one).
    static func setPin(_ on: Bool) -> Bool { call("accounts?pin=\(on ? "on" : "off")") }
    static func setNotificationPlaces(_ on: Bool) -> Bool { call("accounts?places=\(on ? "on" : "off")") }

    /// How accounts sign in: `server=old`, `google=on`, `outcome=pending|done|offline|<error code>`, `imap=on|off`, `life=<seconds>`,
    /// `microsoft=broken` (see `signIn` in server.mjs), several joined with `&`.
    static func setSignIn(_ query: String) -> Bool { call("signin?\(query)") }

    /// What the sign-in routes received, oldest first: `start`, `start <account>`, `check`, `cancel`, `reconnect <account>`,
    /// `add <address> <IMAP host> <length of the password>`.
    static func signInCalls() -> [String] { get("signin")?["calls"] as? [String] ?? [] }

    /// What the mock holds for each account: `notifications` (nil on an older server) and whether it is muted.
    static func accountChoices() -> [String: String?] {
        let rows = get("accounts")?["accounts"] as? [[String: Any]] ?? []
        return Dictionary(uniqueKeysWithValues: rows.compactMap { row in (row["id"] as? String).map { ($0, row["notifications"] as? String) } })
    }

    /// The `chatNotifications` of the preferences, as the mock holds it (nil: none).
    static func chatDefault() -> String? { state()?.prefs["chatNotifications"] as? String }

    /// The `sender_verified` of the mail list's rows: `true`, `false` or `absent` (a server before it).
    static func setSenderVerified(_ mode: String) -> Bool { call("mail?verified=\(mode)") }

    /// « Dîner samedi ? »: the server that received it reports a failure for its sender.
    static func warnOfTheSender() -> Bool { call("mail?warning=1") }

    /// The draft « Sortie vélo dimanche » was saved encrypted by the web.
    static func encryptTheDraft() -> Bool { call("mail?encryptedDraft=1") }

    /// The draft « Sortie vélo dimanche » holds two files, `parcours.pdf` (part 2) and `carte.png` (part 3).
    static func giveTheDraftFiles() -> Bool { call("mail?draftFiles=1") }

    /// « Photos de la randonnée » carries a file of every kind: PDF (one with a password, one broken), picture, video, text...
    static func attachEveryKindOfFile() -> Bool { call("mail?everyFile=1") }

    /// « Dîner samedi ? » is laid out from the height of its window (`min-height: 100vh`).
    static func makeAMailAsTallAsItsWindow() -> Bool { call("mail?tall=1") }

    /// Its text, written on the web, holds a picture.
    static func giveTheDraftPictures() -> Bool { call("mail?draftPictures=1") }

    /// The next message is taken, but the answer is lost on the way.
    static func loseTheNextAnswer() -> Bool { call("send?lost=1") }

    /// The next message is refused: its key is known with another content.
    static func refuseTheNextAsChanged() -> Bool { call("send?changed=1") }

    /// The bodies of the messages sent (`sent`) and of the drafts saved (`drafts`), oldest first.
    static func composed(_ kind: String) -> [[String: Any]] { get("compose")?[kind] as? [[String: Any]] ?? [] }

    /// « Rendez-vous signé » has a third part after its signature.
    static func forgeTheSignedMail() -> Bool { call("mail?forged=1") }

    /// The live updates are closed with 1008 « Unauthorized »; `meAnswers`: `auth.me` still answers the user.
    static func endSession(meAnswers: Bool = false) -> Bool { call(meAnswers ? "end-session?me=ok" : "end-session") }

    /// Where the held send is: `sending`, `failed` or `sent`; `awaiting`: the mail server has not answered yet.
    static func setHeldSend(_ status: String, awaiting: Bool = false) -> Bool { call("send?status=\(status)\(awaiting ? "&awaiting=1" : "")") }

    /// The server has Newsletters and Promotions: five senders, and two mails filed in the first account's « Promotions ».
    static func enableNews() -> Bool { call("news?on=1") }

    /// What the newsletter and promotion routes received, oldest first.
    static func newsCalls() -> [String] { get("news")?["calls"] as? [String] ?? [] }

    /// The assistant is on, on the instance's account.
    static func enableAssistant() -> Bool { call("ai?on=1") }

    /// The `context` of every question asked to the assistant, oldest first.
    static func assistantContexts() -> [[String: Any]] { get("ai")?["contexts"] as? [[String: Any]] ?? [] }

    /// The recovery address: `old` (never says what waits for its link), `absent` (no such route) or `new`.
    static func setRecoveryServer(_ server: String) -> Bool { call("recovery?server=\(server)") }

    /// The link mailed to the pending address was opened.
    static func openRecoveryLink() -> Bool { call("recovery?confirm=1") }

    /// Every change asked for, oldest first: the address (`null`: removed), then `password` or `-`.
    static func recoveryCalls() -> [String] { get("recovery")?["calls"] as? [String] ?? [] }

    /// The decoration images the app asked for, in order (`phenix`, `mythique-small`...).
    static func decorationFetches() -> [String] { get("chat")?["decorationFetches"] as? [String] ?? [] }

    /// Messages made only of emojis (1, 3 and 10 of them), then an ordinary one, in the first salon.
    static func addEmojiMessages() -> Bool { call("chat?emoji=1") }

    /// The server has decorations (`features.decorations`): a ring around the photo of each member, from the directory.
    static func enableDecorations() -> Bool { call("chat?decorations=on") }

    /// The bot channel "bots", the bot djsnake (prefix `!`: play, pause, skip) and its tile in "Café". Call after `enableRooms`.
    static func enableBots() -> Bool { call("chat?bots=on") }

    /// What the user sent, oldest first, as `<conversation id>:<text>` (`bots:<text>` for the bot channel).
    static func sentMessages() -> [String] { get("chat")?["sent"] as? [String] ?? [] }

    /// Joins fail with this HTTP status (429, 502, 403), or work again with `nil`.
    static func failRoomJoins(_ status: Int?) -> Bool { call("chat?roomJoin=\(status ?? 0)") }

    /// Sophie comes into "Café" and the sockets are told (`chat` frame of kind `rooms`).
    static func sophieJoinsCafe() -> Bool { call("chat?roomEvent=1") }

    /// What the rooms' routes received, oldest first: `join:<room>`, `mute:<identity>`, `remove:<identity>`.
    static func roomActions() -> [String] { get("chat")?["roomActions"] as? [String] ?? [] }

    /// The rooms as the mock holds them.
    static func rooms() -> [[String: Any]] { get("chat")?["rooms"] as? [[String: Any]] ?? [] }

    /// What the app told the mock's WebSocket (`activity` frames): the open sockets and every frame, oldest first.
    static func wsActivity() -> (sockets: Int, frames: [[String: Any]])? {
        guard let json = get("ws-activity") else { return nil }
        return (json["sockets"] as? Int ?? 0, json["activity"] as? [[String: Any]] ?? [])
    }


    private static func get(_ path: String) -> [String: Any]? {
        guard let url = URL(string: "\(url)/__mock/\(path)") else { return nil }
        let done = DispatchSemaphore(value: 0)
        let box = Box()
        URLSession.shared.dataTask(with: url) { data, _, _ in
            box.json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            done.signal()
        }.resume()
        guard done.wait(timeout: .now() + 10) == .success else { return nil }
        return box.json
    }

    /// The status the user chose, nil for automatic.
    static func chatPresenceStatus() -> String? {
        guard let url = URL(string: "\(url)/__mock/chat") else { return nil }
        let done = DispatchSemaphore(value: 0)
        let box = Box()
        URLSession.shared.dataTask(with: url) { data, _, _ in
            box.json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            done.signal()
        }.resume()
        done.wait()
        return box.json?["presenceStatus"] as? String
    }

    /// The conversations of the first account's inbox: `recent` dates « Budget du projet Lac » today (it sits far down the
    /// list otherwise), `long` adds a conversation of nine mails, `together` writes « Garder les conversations ensemble ».
    static func conversations(recent: Bool = false, long: Bool = false, together: Bool? = nil) -> Bool {
        var query: [String] = []
        if recent { query.append("recent=1") }
        if long { query.append("long=1") }
        if let together { query.append("together=\(together ? 1 : 0)") }
        return call("mail?" + query.joined(separator: "&"))
    }

    /// What the mock holds now: the ids left in the first account's inbox and Sent folder, and the user's preferences.
    static func state() -> (inbox: [String], sent: [String], prefs: [String: Any])? {
        guard let url = URL(string: "\(url)/__mock/state") else { return nil }
        let done = DispatchSemaphore(value: 0)
        let box = Box()
        URLSession.shared.dataTask(with: url) { data, _, _ in
            box.json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            done.signal()
        }.resume()
        guard done.wait(timeout: .now() + 10) == .success, let json = box.json else { return nil }
        return (json["inbox"] as? [String] ?? [], json["sent"] as? [String] ?? [], json["prefs"] as? [String: Any] ?? [:])
    }

    private final class Box: @unchecked Sendable {
        var json: [String: Any]?
    }

    private static func call(_ path: String) -> Bool {
        guard let url = URL(string: "\(url)/__mock/\(path)") else { return false }
        let done = DispatchSemaphore(value: 0)
        let answer = Answer()
        URLSession.shared.dataTask(with: url) { _, response, _ in
            answer.ok = (response as? HTTPURLResponse)?.statusCode == 200
            done.signal()
        }.resume()
        return done.wait(timeout: .now() + 10) == .success && answer.ok
    }

    private final class Answer: @unchecked Sendable {
        var ok = false
    }
}
