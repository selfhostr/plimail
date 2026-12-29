public import Foundation
public import HTTPTypes
public import OpenAPIRuntime
import PlimailKit

/// The API of `MockServer/server.mjs`, in process: the same fixtures, user `alex` / `demo-password`, TOTP
/// `123456`, and the session in a `connect.sid` cookie. It records every request it answers.
public final class FixtureTransport: ClientTransport, @unchecked Sendable {
    public static let username = "alex"
    public static let password = "demo-password"
    public static let totpCode = "123456"
    /// A user the server requires a second factor of, who has none: the sign-in answers with an enrolment token.
    public static let enrollingUsername = "sam"
    /// Same, on a server from before the enrolment routes (no token in the answer).
    public static let oldServerUsername = "olga"
    /// A user whose mailed code could not be sent (503 `code_not_sent`).
    public static let unsendableUsername = "mute"
    public static let enrollmentToken = "enrol" + String(repeating: "E", count: 38)
    public static let enrollmentSecret = "HEIUOGRTDRKEAFYMK5STIUKGNUWUETT7"
    public static let recoveryCodes = ["aaaa-1111", "bbbb-2222", "cccc-3333", "dddd-4444"]
    /// The pairing code of a browser's QR (flow A) and the id of a browser's sign-in request (flow B).
    public static let pairingCode = "pair" + String(repeating: "A", count: 39)
    public static let loginRequestId = "login" + String(repeating: "B", count: 38)
    public static let lockPin = "1234"

    /// `apps/ios/MockServer/fixtures`, found from this source file.
    public static let fixturesDirectory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // PlimailKitTesting
        .deletingLastPathComponent()  // Sources
        .deletingLastPathComponent()  // PlimailKit
        .deletingLastPathComponent()  // ios
        .appendingPathComponent("MockServer/fixtures")

    /// `apps/ios/PGPCore/testdata`: the OpenPGP test keys and messages, made by OpenPGP.js.
    public static let pgpTestdata = fixturesDirectory
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("PGPCore/testdata")

    public static func pgpTestdata(_ name: String) throws -> Data {
        try Data(contentsOf: pgpTestdata.appendingPathComponent(name))
    }

    private let lock = NSLock()
    private var recorded: [HTTPRequest] = []
    private var recordedBodies: [Data] = []
    private var draftUid = 100
    private var tokens: Set<String> = []
    private var issued = 0
    /// Pairing id: the S256 challenge of its claim, and the exchanges made.
    private var pairings: [String: (challenge: String, exchanges: Int)] = [:]
    private var unlockFailures = 0
    /// The keyring of `pgp.json`, as the keyring routes change it.
    private var keyring: [[String: Any]]?
    public var requests: [HTTPRequest] { lock.withLock { recorded } }
    /// The JSON body of the last request that had one.
    public var lastBody: [String: Any]? {
        lock.withLock { recordedBodies.last }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    private static var iso: ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }

    public init() {}

    public static func fixture(_ name: String) throws -> Any {
        let data = try Data(contentsOf: fixturesDirectory.appendingPathComponent("\(name).json"))
        return try JSONSerialization.jsonObject(with: data)
    }

    public func send(
        _ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String
    ) async throws -> (HTTPResponse, HTTPBody?) {
        lock.withLock { recorded.append(request) }
        let components = URLComponents(string: request.path ?? "") ?? URLComponents()
        let query = Dictionary(
            (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        let session = request.headerFields[.cookie].flatMap { cookie in
            cookie.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
                .first { $0.hasPrefix("connect.sid=") }?.dropFirst("connect.sid=".count)
        }.map(String.init)
        let json: [String: Any]
        if let body {
            let data = try await Data(collecting: body, upTo: 1 << 20)
            lock.withLock { recordedBodies.append(data) }
            json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        } else {
            json = [:]
        }
        let route = "\(request.method.rawValue) \(components.path)"

        if request.method != .get && request.headerFields[.init("X-Requested-With")!] == nil {
            return try reply(403, ["error": "Missing required X-Requested-With header"])
        }
        switch route {
        case "POST /api/auth/login":
            guard json["username"] as? String == Self.username, json["password"] as? String == Self.password else {
                return try reply(401, ["error": "Invalid credentials"])
            }
            return try reply(200, ["requiresTOTP": true, "deviceTrustAvailable": false], cookie: "pending-2fa")
        case "POST /api/auth/2fa/challenge":
            guard session == "pending-2fa", json["code"] as? String == Self.totpCode else {
                return try reply(401, ["error": "Invalid code"])
            }
            return try reply(200, ["user": try Self.fixture("user")], cookie: "signed-in")
        case "POST /api/auth/device-login":
            return try deviceLogin(json)
        case "POST /api/auth/device-login/enrollment/setup":
            guard json["enrollmentToken"] as? String == Self.enrollmentToken else {
                return try reply(400, ["error": "No pending enrollment"])
            }
            let qr = "data:image/png;base64," + Self.pixel.base64EncodedString()
            return try reply(200, ["secret": Self.enrollmentSecret, "qrCode": qr])
        case "POST /api/auth/device-login/enrollment/enable":
            guard json["enrollmentToken"] as? String == Self.enrollmentToken else {
                return try reply(400, ["error": "Session expired. Please log in again."])
            }
            guard json["code"] as? String == Self.totpCode else {
                return try reply(400, ["error": "Invalid code, check your device clock and try again."])
            }
            let token = lock.withLock { issueToken() }
            return try reply(200, [
                "token": token, "expiresAt": "2027-03-03T08:00:00.000Z", "device": Self.device,
                "user": try Self.fixture("user"), "recoveryCodes": Self.recoveryCodes,
            ])
        case "POST /api/auth/qr/pairings/claim":
            guard json["code"] as? String == Self.pairingCode, let challenge = json["codeChallenge"] as? String else {
                return try reply(404, ["error": "Pairing code not found or expired", "code": "expired"])
            }
            let id = "pairing" + String(repeating: "C", count: 36)
            lock.withLock { pairings[id] = (challenge, 0) }
            return try reply(200, ["id": id, "status": "claimed", "expiresAt": "2026-12-03T08:02:00.000Z", "expiresIn": 120])
        case "POST /api/auth/qr/pairings/exchange":
            return try exchange(json)
        default:
            break
        }
        let bearer = request.headerFields[.authorization].flatMap { value in
            value.hasPrefix("Bearer ") ? String(value.dropFirst("Bearer ".count)) : nil
        }
        if let bearer, !lock.withLock({ tokens.contains(bearer) }) {
            return try reply(401, ["error": "Not authenticated", "code": "invalid_token"])
        }
        guard session == "signed-in" || bearer != nil else { return try reply(401, ["error": "Not authenticated"]) }
        switch route {
        case "POST /api/auth/device-refresh":
            guard let bearer else {
                return try reply(400, ["error": "Only a device token can be refreshed", "code": "device_token_required"])
            }
            let token = lock.withLock { () -> String in
                tokens.remove(bearer)
                return issueToken()
            }
            return try reply(200, ["token": token, "expiresAt": "2027-03-03T08:00:00.000Z", "device": Self.device])
        case "POST /api/mail/send/held-1/cancel":
            return try reply(200, ["cancelled": true])
        case "GET /api/push/config":
            return try reply(200, ["vapidPublicKey": "BPublicVapidKey", "relayUrl": "https://push.example.org"])
        case "POST /api/push/devices":
            guard let endpoint = json["endpoint"] as? String, endpoint.hasPrefix("https://push.example.org/push/") else {
                return try reply(400, ["error": "Push endpoint is not on this instance's relay."])
            }
            return try reply(200, [
                "device": [
                    "id": "e0000000-0000-4000-8000-000000000001", "platform": "ios", "deviceTokenId": NSNull(),
                    "appVersion": json["appVersion"] ?? "", "locale": json["locale"] ?? "", "previews": json["previews"] ?? false,
                    "createdAt": "2026-12-04T08:00:00.000Z", "updatedAt": "2026-12-04T08:00:00.000Z", "lastPushAt": NSNull(),
                ]
            ])
        case "DELETE /api/push/devices/e0000000-0000-4000-8000-000000000001":
            return try reply(200, ["ok": true])
        case "GET /api/auth/preferences":
            return try reply(
                200, [
                    "autoLockMinutes": "1", "theme": "dark", "timeFormat": "12", "keepConversationsTogether": false,
                    "workingHours": ["start": 9, "end": 17], "eventReminderMinutes": 15,
                ])
        case "PATCH /api/auth/preferences":
            return try reply(200, ["ok": true])
        case "POST /api/auth/unlock":
            if json["pin"] as? String == Self.lockPin {
                lock.withLock { unlockFailures = 0 }
                return try reply(200, ["ok": true])
            }
            let failures = lock.withLock { () -> Int in
                unlockFailures += 1
                return unlockFailures
            }
            if failures >= 5 {
                if let bearer { _ = lock.withLock { tokens.remove(bearer) } }
                return try reply(401, ["error": "Too many attempts", "signedOut": true])
            }
            return try reply(401, ["error": "Incorrect PIN"])
        case "POST /api/auth/qr/logins/\(Self.loginRequestId)/scan":
            return try reply(200, [
                "id": Self.loginRequestId, "status": "scanned", "createdAt": "2026-12-03T08:00:00.000Z",
                "expiresAt": "2026-12-03T08:02:00.000Z", "pinRequired": true,
                "requester": [
                    "ip": "198.51.100.7", "location": ["city": "Lausanne", "country": "Suisse"], "browser": "Firefox 140",
                    "os": "Linux", "userAgent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
                    "sameNetwork": false,
                ],
            ])
        case "POST /api/auth/qr/logins/\(Self.loginRequestId)/approve":
            guard let pin = json["pin"] as? String else {
                return try reply(403, ["error": "Enter your lock PIN to approve", "code": "pin_required"])
            }
            guard pin == Self.lockPin else { return try reply(403, ["error": "Incorrect PIN", "code": "wrong_pin"]) }
            return try reply(200, ["ok": true])
        case "POST /api/auth/qr/logins/\(Self.loginRequestId)/deny":
            return try reply(200, ["ok": true])
        default:
            break
        }
        switch route {
        case "GET /api/auth/me":
            var user = try Self.fixture("user") as? [String: Any] ?? [:]
            user.merge(["hasPassword": true, "hasLockPin": true, "lockPinLength": Self.lockPin.count, "locked": false]) {
                _, new in new
            }
            return try reply(200, ["user": user])
        case "POST /api/auth/logout":
            return try reply(200, ["ok": true, "endSessionUrl": NSNull()], cookie: "ended")
        case "GET /api/accounts":
            return try reply(200, try Self.fixture("accounts"))
        case let r where r.hasPrefix("PUT /api/accounts/"):
            let id = String(r.dropFirst("PUT /api/accounts/".count))
            guard var account = (try Self.fixture("accounts") as? [[String: Any]])?.first(where: { $0["id"] as? String == id })
            else { return try reply(404, ["error": "Account not found"]) }
            // A partial update, as the API's: a field that is absent keeps its value.
            for (key, value) in json { account[key] = value }
            return try reply(200, account)
        case "GET /api/mail/messages":
            let lists = try Self.fixture("messages") as? [String: [String: Any]] ?? [:]
            let key = "\(query["accountId"] ?? "")/\(query["folder"] ?? "")"
            // `limit` and `cursor` (the offset as text), as the server pages.
            let all = lists[key]?["messages"] as? [Any] ?? []
            let start = min(all.count, Int(query["cursor"] ?? "") ?? 0)
            let end = min(all.count, start + (Int(query["limit"] ?? "") ?? 50))
            if query["conversations"] == "true" {
                // The first two mails are one conversation of three (the third, the user's reply, is not in this
                // folder); every other mail stands alone.
                let rows = all[start..<end].enumerated().map { n, row -> [String: Any] in
                    var row = row as? [String: Any] ?? [:]
                    if start + n < 2 {
                        row["conversation"] = [
                            "thread_id": "thread-of-three", "count": 3, "subject": "Dîner", "role": "folder", "more": false,
                        ]
                    }
                    return row
                }
                return try reply(200, [
                    "messages": rows, "total": all.count, "groups": rows.count - 1,
                    "nextCursor": end < all.count ? String(end) as Any : NSNull(),
                ])
            }
            return try reply(200, [
                "messages": Array(all[start..<end]), "total": all.count,
                "nextCursor": end < all.count ? String(end) as Any : NSNull(),
            ])
        case "GET /api/search":
            let lists = try Self.fixture("messages") as? [String: [String: Any]] ?? [:]
            let text = (query["q"] ?? "").trimmingCharacters(in: .whitespaces).lowercased()
            let found = lists.keys.sorted().flatMap { lists[$0]?["messages"] as? [[String: Any]] ?? [] }.filter { m in
                let words = ["subject", "from_name", "from_email", "snippet"].compactMap { m[$0] as? String }
                return !text.isEmpty && m["folder"] as? String != "Trash"
                    && (query["accountId"] == nil || m["account_id"] as? String == query["accountId"])
                    && words.joined(separator: " ").lowercased().contains(text)
            }.map { m in m.merging(["thread_id": NSNull()]) { _, new in new } }
            return try reply(200, ["messages": found, "query": query["q"] ?? ""])
        case "POST /api/mail/draft":
            guard json["accountId"] is String else { return try reply(400, ["error": "accountId required"]) }
            let uid = lock.withLock { () -> Int in
                draftUid += 1
                return draftUid
            }
            return try reply(200, ["uid": uid, "folder": "Drafts"])
        case "POST /api/mail/sync":
            return try reply(200, ["ok": true])
        case "POST /api/mail/messages/bulk-archive":
            return try reply(200, ["ok": true, "archived": json["ids"] ?? [], "noArchiveFolder": []])
        case "POST /api/mail/messages/bulk-read":
            return try reply(200, ["ok": true, "updated": json["ids"] ?? []])
        case "POST /api/mail/mark-all-read":
            guard json["accountId"] is String else { return try reply(400, ["error": "accountId required"]) }
            return try reply(200, ["ok": true])
        case "POST /api/mail/messages/bulk-move":
            return try reply(200, ["ok": true, "moved": json["ids"] ?? []])
        case "POST /api/mail/send":
            guard let to = json["to"] as? [String], !to.isEmpty else {
                return try reply(400, ["error": "At least one recipient is required"])
            }
            if let hold = json["undoSeconds"] as? Double, hold > 0 {
                return try reply(202, [
                    "ok": true, "pending": true, "pendingId": "held-1", "sendAt": "2026-12-03T08:00:06.000Z",
                    "remainingMs": hold * 1000,
                ])
            }
            return try reply(200, ["ok": true, "sentCopySaved": true, "rejected": [], "sentFolder": "Sent"])
        case "POST /api/mail/messages/m-nomid/snooze":
            return try reply(400, ["error": "Message has no Message-ID header — cannot snooze"])
        case "POST /api/mail/messages/m-1/snooze":
            guard let until = json["until"] as? String, !until.isEmpty else {
                return try reply(400, ["error": "until is required"])
            }
            return try reply(200, ["ok": true])
        case "POST /api/mail/messages/m-1/unsnooze":
            return try reply(200, ["ok": true, "restored": 1])
        case "POST /api/mail/folders":
            guard let name = json["name"] as? String, !name.isEmpty else { return try reply(400, ["error": "Invalid folder name"]) }
            let parent = (json["parentPath"] as? String).map { $0 + "/" } ?? ""
            return try reply(200, ["ok": true, "path": parent + name])
        case "POST /api/mail/folders/rename":
            guard let old = json["oldPath"] as? String, let name = json["newName"] as? String else {
                return try reply(400, ["error": "Missing required fields"])
            }
            let parent = old.split(separator: "/").dropLast().joined(separator: "/")
            return try reply(200, ["ok": true, "newPath": parent.isEmpty ? name : parent + "/" + name])
        case "POST /api/mail/folders/move":
            guard let path = json["path"] as? String else { return try reply(400, ["error": "Invalid folder path"]) }
            if path == "Sent" {
                return try reply(400, [
                    "error": "Special folders cannot be moved.", "code": "protected",
                ])
            }
            let leaf = path.split(separator: "/").last.map(String.init) ?? path
            let parent = (json["parentPath"] as? String).map { $0 + "/" } ?? ""
            return try reply(200, ["ok": true, "newPath": parent + leaf])
        case "POST /api/mail/folders/delete":
            return try reply(200, ["ok": true])
        case "POST /api/mail/scheduled":
            guard let to = json["to"] as? [String], !to.isEmpty else {
                return try reply(400, ["error": "accountId and to required"])
            }
            guard let sendAt = json["sendAt"] as? String, let at = Self.iso.date(from: sendAt),
                at.timeIntervalSinceNow > 60
            else {
                return try reply(400, [
                    "error": "The scheduled time must be at least a minute from now.", "code": "too_soon",
                ])
            }
            return try reply(201, ["id": "5f0f4b2a-1b7e-4c3d-8a55-0c9d6a1e7b10", "sendAt": sendAt, "status": "scheduled"])
        case "GET /api/calendar/accounts":
            return try reply(200, try Self.calendar("accounts"))
        case "GET /api/calendar/calendars":
            return try reply(200, try Self.calendar("calendars"))
        case "GET /api/calendar/events":
            return try reply(200, ["events": try Self.calendar("events")])
        case "POST /api/calendar/events":
            // A colour the calendar does not offer is refused, as the server does (400 `color_unavailable`).
            if let color = json["color"] as? String {
                let calendars = try Self.calendar("calendars") as? [[String: Any]] ?? []
                let offered = calendars.first { $0["id"] as? String == json["calendarId"] as? String }?["eventColors"]
                if (offered as? [String])?.contains(color) != true {
                    return try reply(400, [
                        "error": "This colour is not available for this calendar", "code": "color_unavailable",
                    ])
                }
            }
            return try reply(200, ["ok": true, "eventId": "new-event"])
        case "GET /api/calendar/reminder-defaults":
            return try reply(200, ["defaults": try Self.calendar("reminderDefaults")])
        case "GET /api/calendar/reminders/due":
            return try reply(200, ["reminders": try Self.calendar("due")])
        case "GET /api/calendar/invitations":
            return try reply(200, ["invitations": try Self.calendar("invitations"), "answered": []])
        case "POST /api/calendar/invitations/reply":
            let open = (try Self.calendar("invitations") as? [[String: Any]] ?? []).map { $0["uid"] as? String }
            guard open.contains(json["uid"] as? String) else {
                return try reply(404, ["error": "This invitation is no longer open", "code": "gone"])
            }
            return try reply(200, ["ok": true, "invitesSent": 1])
        case "GET /api/address-books":
            let books = try Self.fixture("address-books") as? [String: Any]
            return try reply(200, books?["books"] ?? [])
        case let path where path.hasPrefix("GET /api/address-books/contacts/"):
            let books = try Self.fixture("address-books") as? [String: Any]
            let cards = books?["cards"] as? [[String: Any]] ?? []
            let id = path.split(separator: "/").last.map(String.init)
            guard let card = cards.first(where: { $0["id"] as? String == id }) else { return try reply(404, ["error": "Not found"]) }
            return try reply(200, card)
        case let path where path.hasPrefix("GET /api/address-books/") && path.hasSuffix("/contacts"):
            let books = try Self.fixture("address-books") as? [String: Any]
            let cards = books?["cards"] as? [[String: Any]] ?? []
            let list = cards.filter { card in (card["bookId"] as? String).map { path.contains($0) } ?? false }
            return try reply(200, ["contacts": list, "truncated": false])
        case "GET /api/contacts":
            let all = try Self.fixture("contacts") as? [[String: Any]] ?? []
            let q = (query["q"] ?? "").lowercased()
            let list = all.filter { contact in
                let text = ["display_name", "first_name", "last_name", "primary_email"]
                    .compactMap { contact[$0] as? String }.joined(separator: " ").lowercased()
                let auto = (contact["is_auto"] as? Bool).map { $0 ? "true" : "false" }
                return (query["is_auto"] == nil || query["is_auto"] == auto) && (q.isEmpty || text.contains(q))
            }
            return try reply(200, ["contacts": list, "total": list.count])
        case "POST /api/contacts":
            var contact = (try Self.fixture("contacts") as? [[String: Any]])?.first ?? [:]
            contact.removeValue(forKey: "has_contact_photo")
            let emails = json["emails"] as? [[String: Any]] ?? []
            contact.merge([
                "id": "c0000000-0000-4000-8000-000000000099", "display_name": json["displayName"] ?? NSNull(),
                "primary_email": emails.first?["value"] ?? NSNull(), "emails": emails, "phones": json["phones"] ?? [],
                "organization": json["organization"] ?? NSNull(),
            ]) { _, new in new }
            return try reply(201, contact)
        case "PATCH /api/contacts/c0000000-0000-4000-8000-000000000001":
            var contact = (try Self.fixture("contacts") as? [[String: Any]])?.first ?? [:]
            contact.removeValue(forKey: "has_contact_photo")
            // A partial update, as the API's: a field that is absent keeps its value.
            let emails = json["emails"] as? [[String: Any]] ?? contact["emails"] as? [[String: Any]] ?? []
            contact["emails"] = emails
            contact["primary_email"] = emails.first?["value"] ?? NSNull()
            for (field, key) in [("displayName", "display_name"), ("phones", "phones"), ("organization", "organization")] {
                if let value = json[field] { contact[key] = value }
            }
            contact["is_auto"] = false
            return try reply(200, contact)
        case "DELETE /api/contacts/c0000000-0000-4000-8000-000000000001":
            return try reply(200, ["ok": true])
        case "GET /api/auth/sessions":
            return try reply(200, try Self.fixture("sessions"))
        case "GET /api/pgp/kdf":
            return try reply(200, ["salt": try Self.pgp()["salt"] ?? ""])
        case "GET /api/pgp/keys":
            let keys = try (Self.pgp()["ownKeys"] as? [[String: Any]] ?? []).map { row in
                var key = row
                key["armoredPublic"] = String(decoding: try Self.pgpTestdata(row["publicFile"] as? String ?? ""), as: UTF8.self)
                key["armoredPrivate"] = String(decoding: try Self.pgpTestdata(row["privateFile"] as? String ?? ""), as: UTF8.self)
                key.removeValue(forKey: "publicFile")
                key.removeValue(forKey: "privateFile")
                return key
            }
            return try reply(200, ["keys": keys])
        case "GET /api/pgp/keyring":
            return try reply(200, ["keys": try currentKeyring()])
        case "POST /api/pgp/keyring":
            let armored = (json["armored"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let importable = try Self.ring(Self.pgp()["importable"])
            guard let row = importable.first(where: {
                ($0["armored"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) == armored
            }) else {
                return try reply(400, ["error": "Not an OpenPGP public key", "code": "invalid_key"])
            }
            let ring = try currentKeyring().filter { $0["fingerprint"] as? String != row["fingerprint"] as? String }
            lock.withLock { keyring = ring + [row] }
            return try reply(201, ["added": [row]])
        case "POST /api/pgp/lookup":
            let emails = (json["emails"] as? [String] ?? []).map { $0.lowercased() }
            let ring = try currentKeyring()
            var results: [String: Any] = [:]
            for email in emails {
                let keys = ring.filter { $0["email"] as? String == email }.map { k in
                    ["fingerprint": k["fingerprint"] ?? "", "armored": k["armored"] ?? "", "source": k["source"] ?? "",
                     "verified": k["verified"] ?? false]
                }
                results[email] = ["source": keys.isEmpty ? NSNull() : "keyring" as Any, "keys": keys]
            }
            return try reply(200, ["results": results])
        default:
            break
        }
        let parts = components.path.split(separator: "/").map(String.init)
        if parts.count == 4, parts[1] == "pgp", parts[2] == "keyring", request.method == .patch || request.method == .delete {
            let fingerprint = parts[3].lowercased()
            var ring = try currentKeyring()
            guard let index = ring.firstIndex(where: { $0["fingerprint"] as? String == fingerprint }) else {
                return try reply(404, ["error": "Not found"])
            }
            if request.method == .delete { ring.remove(at: index) } else { ring[index]["verified"] = json["verified"] as? Bool ?? false }
            lock.withLock { keyring = ring }
            return try reply(200, ["ok": true])
        }
        if request.method == .get, parts.count == 4, parts[1] == "accounts", parts[3] == "folders" {
            let folders = try Self.fixture("folders") as? [String: Any] ?? [:]
            return try reply(200, folders[parts[2]] ?? [])
        }
        if parts.count == 5, parts[1] == "calendar", parts[2] == "accounts", parts[4] == "sync" {
            return try reply(200, ["ok": true, "account": (try Self.calendar("accounts") as? [Any])?.first ?? [:]])
        }
        if parts.count == 5, parts[1] == "calendar", parts[2] == "events", parts[4] == "reminders" {
            if request.method == .put { return try reply(200, ["ok": true]) }
            let all = try Self.calendar("reminders") as? [String: Any] ?? [:]
            return try reply(200, ["reminders": all[parts[3]] ?? []])
        }
        if parts.count == 5, parts[1] == "calendar", parts[2] == "events", parts[4] == "reply" {
            return try reply(200, ["ok": true, "invitesSent": 1])
        }
        if request.method == .delete, parts.count == 4, parts[1] == "mail", parts[2] == "draft" {
            return try reply(200, ["ok": true])
        }
        if request.method == .get, parts.count == 3, parts[1] == "signature-images" {
            var fields = HTTPFields()
            fields[.contentType] = "image/png"
            return (HTTPResponse(status: .ok, headerFields: fields), HTTPBody(Self.pixel))
        }
        if parts.count >= 4, parts[1] == "mail", parts[2] == "messages" {
            return try message(parts[3], action: parts.dropFirst(4).joined(separator: "/"), method: request.method, json)
        }
        return try reply(404, ["error": "Not found"])
    }

    /// `/api/mail/messages/<id>[/action]`, on the messages of `messages.json`.
    private func message(_ id: String, action: String, method: HTTPRequest.Method, _ json: [String: Any]) throws
        -> (HTTPResponse, HTTPBody?)
    {
        let lists = try Self.fixture("messages") as? [String: [String: Any]] ?? [:]
        let all = lists.values.flatMap { $0["messages"] as? [[String: Any]] ?? [] }
        guard var message = all.first(where: { $0["id"] as? String == id }) else {
            return try reply(404, ["error": "Message not found"])
        }
        switch (method, action) {
        case (.get, ""):
            message["unsubscribed_at"] = NSNull()
            return try reply(200, message)
        case (.delete, ""):
            return try reply(200, ["ok": true])
        case (.get, "body"):
            let bodies = try Self.fixture("bodies") as? [String: Any] ?? [:]
            return try reply(200, bodies[id] ?? Self.textBody(message["snippet"] as? String ?? ""))
        case (.patch, "read"):
            return try reply(200, ["ok": true, "is_read": json["read"] as? Bool ?? false])
        case (.patch, "star"):
            return try reply(200, ["ok": true, "is_starred": json["starred"] as? Bool ?? false])
        case (.get, "raw.eml"):
            guard let file = (try Self.pgp()["raw"] as? [String: String])?[id] else {
                return try reply(404, ["error": "Message not found"])
            }
            var fields = HTTPFields()
            fields[.contentType] = "message/rfc822"
            return (HTTPResponse(status: .ok, headerFields: fields), HTTPBody(try Self.pgpTestdata(file)))
        case (.get, "image"), (.get, _) where action.hasPrefix("attachments/"):
            var fields = HTTPFields()
            fields[.contentType] = "application/octet-stream"
            // The server always names a downloaded attachment; a captive Wi-Fi's page never does.
            if action.hasPrefix("attachments/") { fields[.contentDisposition] = "attachment; filename=\"file.bin\"" }
            return (HTTPResponse(status: .ok, headerFields: fields), HTTPBody(Self.pixel))
        default:
            return try reply(404, ["error": "Not found"])
        }
    }

    /// A 1×1 PNG, the answer of the image proxy, of a signature image and of an attachment download.
    public static let pixel = Data(
        base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")!

    private static func pgp() throws -> [String: Any] {
        try fixture("pgp") as? [String: Any] ?? [:]
    }

    /// Keyring rows of `pgp.json`, the armored key read from its `file`.
    private static func ring(_ rows: Any?) throws -> [[String: Any]] {
        try (rows as? [[String: Any]] ?? []).map { row in
            var key = row
            key["armored"] = String(decoding: try pgpTestdata(row["file"] as? String ?? ""), as: UTF8.self)
            key.removeValue(forKey: "file")
            return key
        }
    }

    private func currentKeyring() throws -> [[String: Any]] {
        if let ring = lock.withLock({ keyring }) { return ring }
        let ring = try Self.ring(Self.pgp()["keyring"])
        lock.withLock { keyring = ring }
        return ring
    }

    private static func calendar(_ key: String) throws -> Any {
        (try fixture("calendar") as? [String: Any])?[key] ?? []
    }

    private static func textBody(_ text: String) -> [String: Any] {
        [
            "html": NSNull(), "darkCss": NSNull(), "lightOnly": false, "inlineImagesFitted": false, "text": text,
            "attachments": [], "pgp": NSNull(), "hasBlockedRemoteImages": false, "remoteImagesBlocked": false,
            "remoteImagesProxied": false, "trackersBlocked": 0, "senderEmail": NSNull(), "senderName": NSNull(),
            "forwardedFromEmail": NSNull(), "forwardedFromName": NSNull(), "forwardedVia": NSNull(),
            "bccAddresses": [],
        ]
    }

    /// `auth.deviceLogin`: the password, then the TOTP of the challenge, then a device token.
    private func deviceLogin(_ json: [String: Any]) throws -> (HTTPResponse, HTTPBody?) {
        if let challenge = json["challenge"] as? String {
            guard challenge == "challenge-1" else { return try reply(400, ["error": "No pending authentication"]) }
            guard json["code"] as? String == Self.totpCode else { return try reply(401, ["error": "Invalid code"]) }
            let token = lock.withLock { issueToken() }
            return try reply(200, [
                "token": token, "expiresAt": "2027-03-03T08:00:00.000Z", "device": Self.device,
                "user": try Self.fixture("user"),
            ])
        }
        let name = json["username"] as? String
        guard [Self.username, Self.enrollingUsername, Self.oldServerUsername, Self.unsendableUsername].contains(name),
            json["password"] as? String == Self.password
        else { return try reply(401, ["error": "Invalid credentials"]) }
        guard json["deviceName"] is String, json["platform"] as? String == "ios" else {
            return try reply(400, ["error": "deviceName is required (1 to 100 characters)"])
        }
        switch name {
        case Self.enrollingUsername:
            return try reply(200, [
                "requiresMFAEnrollment": true, "enrollmentToken": Self.enrollmentToken, "expiresIn": 600,
            ])
        case Self.oldServerUsername: return try reply(200, ["requiresMFAEnrollment": true])
        case Self.unsendableUsername:
            return try reply(503, [
                "error": "The sign-in code could not be sent, try again in a few minutes", "code": "code_not_sent",
            ])
        default: return try reply(200, ["requiresTOTP": true, "challenge": "challenge-1", "expiresIn": 300])
        }
    }

    /// `auth.qrPairExchange`: the verifier must hash to the claimed challenge; the first exchange finds the pairing
    /// still waiting for the computer, the next one completes it (the browser approved meanwhile).
    private func exchange(_ json: [String: Any]) throws -> (HTTPResponse, HTTPBody?) {
        guard let id = json["id"] as? String, let verifier = json["codeVerifier"] as? String,
            let pairing = lock.withLock({ pairings[id] })
        else { return try reply(404, ["error": "Pairing not found or expired", "code": "expired"]) }
        guard Pkce.challenge(for: verifier) == pairing.challenge else {
            return try reply(403, ["error": "Wrong verifier", "code": "wrong_verifier"])
        }
        let exchanges = lock.withLock { () -> Int in
            pairings[id]?.exchanges += 1
            return pairings[id]?.exchanges ?? 0
        }
        if exchanges == 1 { return try reply(200, ["status": "claimed", "expiresAt": "2026-12-03T08:02:00.000Z"]) }
        let token = lock.withLock { () -> String in
            pairings[id] = nil
            return issueToken()
        }
        return try reply(200, ["status": "completed", "token": token, "device": Self.device, "user": try Self.fixture("user")])
    }

    /// Under the lock.
    private func issueToken() -> String {
        issued += 1
        let token = "plmd_test\(issued)" + String(repeating: "x", count: 30)
        tokens.insert(token)
        return token
    }

    private static var device: [String: Any] {
        [
            "id": "d0000000-0000-4000-8000-000000000001", "name": "iPhone", "platform": "ios",
            "createdAt": "2026-12-03T08:00:00.000Z", "lastUsedAt": NSNull(), "lastIp": NSNull(), "current": false,
        ]
    }

    private func reply(_ status: Int, _ object: Any, cookie: String? = nil) throws -> (HTTPResponse, HTTPBody?) {
        var fields = HTTPFields()
        fields[.contentType] = "application/json"
        if let cookie { fields[.setCookie] = "connect.sid=\(cookie); Path=/; HttpOnly; SameSite=Lax" }
        let data = try JSONSerialization.data(withJSONObject: object)
        return (HTTPResponse(status: .init(code: status), headerFields: fields), HTTPBody(data))
    }
}
