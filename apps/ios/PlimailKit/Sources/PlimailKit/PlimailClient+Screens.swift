public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

// The calls of the reading, writing, agenda, contacts and settings screens.

extension PlimailClient {
    // MARK: Mail

    /// Asks the server to sync now (`accountId` nil: every account). The server limits how often.
    public func syncNow(accountId: String? = nil) async throws {
        try await signedIn {
            switch try await client.mailSyncNow(body: .json(.init(accountId: accountId))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func message(id: String) async throws -> MessageDetail {
        try await signedIn {
            let (output, signals) = try await withSignals { try await client.mailGetMessage(path: .init(id: id)) }
            switch output {
            case .ok(let ok):
                var detail = MessageDetail(try ok.body.json)
                detail.replyMarks = signals.marks[detail.id]
                return detail
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The sanitized body. `remoteImages`: this once, through the server's image proxy.
    public func body(messageId: String, remoteImages: Bool = false) async throws -> MessageBody {
        try await signedIn {
            let query = Operations.MailGetBody.Input.Query(remoteImages: remoteImages ? "1" : nil)
            let (output, signals) = try await withSignals {
                try await client.mailGetBody(path: .init(id: messageId), query: query)
            }
            switch output {
            case .ok(let ok):
                let row = try ok.body.json
                var body = MessageBody(row)
                body.trackers = TrackerCount(
                    total: Int(row.trackersBlocked), pixels: signals.trackerKinds?.pixels,
                    links: signals.trackerKinds?.links)
                body.senderWarning = signals.senderWarning
                return body
            case .noContent: return MessageBody(html: nil, text: nil)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .serviceUnavailable(let r): throw PlimailError.rejected("serviceUnavailable", message: try? r.body.json.error)
            case .gatewayTimeout(let r): throw PlimailError.rejected("gatewayTimeout", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// An image of a body, through the server's proxy: `reference` is the `u` of the proxy URL in the HTML.
    public func proxiedImage(messageId: String, reference: String, width: String? = nil) async throws -> Data {
        var query = [URLQueryItem(name: "u", value: reference)]
        if let width { query.append(URLQueryItem(name: "w", value: width)) }
        return try await proxiedImage(messageId: messageId, query: query)
    }

    /// An image of a body, with the query of the proxy URL exactly as the server wrote it in the HTML: `u`,
    /// `w`, and the signature `s` the server adds to the URLs it hands to other clients. The request goes out
    /// with the app's own credential, so a signed or an unsigned URL both load.
    public func proxiedImage(messageId: String, query: [URLQueryItem]) async throws -> Data {
        let path = "/api/mail/messages/\(messageId)/image?" + query.map { item in
            Self.queryEscape(item.name) + "=" + Self.queryEscape(item.value ?? "")
        }.joined(separator: "&")
        let operation = "mail_getImage"
        return try await signedIn {
            let request = HTTPRequest(method: .get, scheme: nil, authority: nil, path: path)
            let (response, body) = try await AuthMiddleware(store: store).intercept(
                request, body: nil, baseURL: serverURL, operationID: operation
            ) { request, body, baseURL in
                try await transport.send(request, body: body, baseURL: baseURL, operationID: operation)
            }
            try ApiShapeMiddleware.verify(response, operationID: operation)
            switch response.status.code {
            case 200:
                guard let body else { throw PlimailError.rejected("emptyImage", message: nil) }
                return try await Data(collecting: body, upTo: 20 << 20)
            case 401: throw PlimailError.unauthorized(nil)
            default: throw PlimailError.rejected("status\(response.status.code)", message: nil)
            }
        }
    }

    /// One of the user's uploaded signature images (`mailSend.getSignatureImage`), `id` being the uuid of its
    /// `/api/signature-images/<uuid>` path: the composer shows it under the text, as the server will send it.
    public func signatureImage(id: String) async throws -> Data {
        guard SignatureImageSource.isUUID(id) else { throw PlimailError.rejected("badImageId", message: nil) }
        let operation = "mailSend_getSignatureImage"
        let path = "/api/signature-images/" + id.lowercased()
        return try await signedIn {
            let request = HTTPRequest(method: .get, scheme: nil, authority: nil, path: path)
            let (response, body) = try await AuthMiddleware(store: store).intercept(
                request, body: nil, baseURL: serverURL, operationID: operation
            ) { request, body, baseURL in
                try await transport.send(request, body: body, baseURL: baseURL, operationID: operation)
            }
            try ApiShapeMiddleware.verify(response, operationID: operation)
            switch response.status.code {
            case 200:
                guard let body else { throw PlimailError.rejected("emptyImage", message: nil) }
                return try await Data(collecting: body, upTo: 6 << 20)
            case 401: throw PlimailError.unauthorized(nil)
            default: throw PlimailError.rejected("status\(response.status.code)", message: nil)
            }
        }
    }

    /// Percent-encodes a query name or value: everything but the unreserved characters.
    static func queryEscape(_ text: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return text.addingPercentEncoding(withAllowedCharacters: allowed) ?? text
    }

    public func attachment(messageId: String, part: String, maxBytes: Int = 100 << 20) async throws -> Data {
        try await signedIn {
            switch try await client.mailGetAttachment(path: .init(id: messageId, part: part)) {
            case .ok(let ok):
                do {
                    return try await Data(collecting: try ok.body.binary, upTo: maxBytes)
                } catch {
                    // The runtime's error for a body past the limit is private: told by its name.
                    if String(describing: type(of: error)).contains("TooManyBytes") { throw FileFetchError.tooLarge }
                    throw error
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other:
                if case .rejected(let label, _) = Self.rejection(other) { throw FileFetchError.from(label: label) }
                throw Self.rejection(other)
            }
        }
    }

    public func setRead(messageId: String, _ read: Bool) async throws {
        try await signedIn {
            switch try await client.mailSetRead(path: .init(id: messageId), body: .json(.init(read: read))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Sets the read state of many messages; returns the ids the server updated. The server takes 500 ids a request.
    @discardableResult
    public func setRead(messageIds: [String], _ read: Bool) async throws -> [String] {
        var updated: [String] = []
        var start = 0
        while start < messageIds.count {
            let chunk = Array(messageIds[start..<min(start + 500, messageIds.count)])
            start += 500
            do {
                updated += try await signedIn {
                    switch try await client.mailBulkRead(body: .json(.init(ids: chunk, read: read))) {
                    case .ok(let ok): return try ok.body.json.updated
                    case .unauthorized: throw PlimailError.unauthorized(nil)
                    case let other: throw Self.rejection(other)
                    }
                }
            } catch {
                // Report what was done; the caller puts back the rest.
                if updated.isEmpty { throw error }
                break
            }
        }
        return updated
    }

    /// Marks every message of `folder` (an IMAP path) read; the whole account when `folder` is nil.
    public func markAllRead(accountId: String, folder: String?) async throws {
        try await signedIn {
            switch try await client.mailMarkAllRead(body: .json(.init(accountId: accountId, folder: folder))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func setStarred(messageId: String, _ starred: Bool) async throws {
        try await signedIn {
            switch try await client.mailSetStar(path: .init(id: messageId), body: .json(.init(starred: starred))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// To the account's Trash; permanently when it is already in the Trash or the Drafts.
    public func delete(messageId: String) async throws {
        try await signedIn {
            switch try await client.mailDeleteMessage(path: .init(id: messageId)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            case .unprocessableContent(let r):
                throw PlimailError.rejected("unprocessableContent", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Sets the message (and its reply chain) aside in the Snoozed folder until `date`; the server brings it back then.
    public func snooze(messageId: String, until date: Date) async throws {
        let until = date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        try await signedIn {
            switch try await client.mailSnooze(path: .init(id: messageId), body: .json(.init(until: until))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    // MARK: Folders

    /// Creates `name` under `parentPath` (the top of the account when nil); answers the server's real path.
    public func createFolder(accountId: String, name: String, parentPath: String?) async throws -> String {
        try await signedIn {
            switch try await client.mailCreateFolder(body: .json(.init(accountId: accountId, name: name, parentPath: parentPath))) {
            case .ok(let ok): return try ok.body.json.path
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Renames the folder's last level to `newName`; answers its new path.
    public func renameFolder(accountId: String, path: String, newName: String) async throws -> String {
        try await signedIn {
            switch try await client.mailRenameFolder(body: .json(.init(accountId: accountId, oldPath: path, newName: newName))) {
            case .ok(let ok): return try ok.body.json.newPath
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Moves the folder (and its subfolders) under `parentPath`, to the top when nil; answers its new path. A refusal
    /// carries the server's `code`: `protected`, `into_itself`, `no_hierarchy`, `exists`, `not_found`.
    public func moveFolder(accountId: String, path: String, parentPath: String?) async throws -> String {
        try await signedIn {
            switch try await client.mailMoveFolder(body: .json(.init(accountId: accountId, path: path, parentPath: parentPath))) {
            case .ok(let ok): return try ok.body.json.newPath
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r):
                let body = try? r.body.json
                throw PlimailError.rejected(
                    body?.value1?.code.rawValue ?? "badRequest", message: body?.value1?.error ?? body?.value2?.error)
            case .conflict: throw PlimailError.rejected("exists", message: nil)
            case .notFound: throw PlimailError.rejected("not_found", message: nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Deletes the folder and its mail from the server; its subfolders stay.
    public func deleteFolder(accountId: String, path: String) async throws {
        try await signedIn {
            switch try await client.mailDeleteFolder(body: .json(.init(accountId: accountId, path: path))) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Brings a snoozed message back to where it was, now.
    public func unsnooze(messageId: String) async throws {
        try await signedIn {
            switch try await client.mailUnsnooze(path: .init(id: messageId)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The ids that were archived; an account without an archive folder leaves its messages where they are.
    @discardableResult
    public func archive(messageIds: [String]) async throws -> [String] {
        try await signedIn {
            switch try await client.mailBulkArchive(body: .json(.init(ids: messageIds))) {
            case .ok(let ok): return try ok.body.json.archived
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Moves to `mailboxPath` of the messages' account; returns the ids that moved.
    @discardableResult
    public func move(messageIds: [String], to mailboxPath: String) async throws -> [String] {
        try await signedIn {
            switch try await client.mailBulkMove(body: .json(.init(ids: messageIds, folder: mailboxPath))) {
            case .ok(let ok): return try ok.body.json.moved
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    static func forwardedParts(_ message: OutgoingMessage) -> [Components.Schemas.ForwardedAttachment] {
        message.forwarded.map { .init(messageId: $0.messageId, part: $0.part, contentId: $0.contentId) }
    }

    /// `key`: `SendKey`'s, the same on a retry. A refusal, or no answer, is a `SendFailure`. `offline`: the phone had no network
    /// when the user asked.
    public func send(_ message: OutgoingMessage, key: String, offline: Bool = false) async throws -> SendOutcome {
        let files = message.files.map {
            Components.Schemas.UploadedAttachment(
                filename: $0.filename, content: $0.data.base64EncodedString(), contentType: $0.contentType,
                encoding: "base64")
        }
        let forwarded = Self.forwardedParts(message)
        let body = Components.Schemas.SendBody(
            accountId: message.from.accountId,
            aliasId: message.from.aliasId,
            to: message.to,
            cc: message.cc.isEmpty ? nil : message.cc,
            bcc: message.bcc.isEmpty ? nil : message.bcc,
            subject: message.subject,
            body: message.body,
            bodyIsHtml: false,
            quotedBody: message.quotedBody,
            quotedBodyHtml: message.quotedBodyHtml,
            editedSignature: message.bodyHasSignature ? "" : nil,
            inReplyTo: message.inReplyTo,
            references: message.references,
            priority: message.priority == .normal ? nil : .init(rawValue: message.priority.rawValue),
            readReceipt: message.readReceipt ? true : nil,
            attachments: files.isEmpty ? nil : files,
            forwardedAttachments: forwarded.isEmpty ? nil : forwarded,
            undoSeconds: message.undoSeconds.map(Double.init),
            draft: message.draft.map { .init(uid: Double($0.uid), folder: $0.folder, accountId: $0.accountId) }
        )
        let status: Int
        let data: Data
        do {
            (status, data) = try await rawJSON(
                .post, "/api/mail/send", body: JSONEncoder().encode(body), headers: [HTTPField.Name("X-Idempotency-Key")!: key],
                operation: "mailSend_send")
        } catch PlimailError.unauthorized(let reason) {
            throw PlimailError.unauthorized(reason)
        } catch let error as CancellationError {
            throw error
        } catch {
            throw SendFailure(noAnswer: error, offlineBefore: offline)
        }
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard status == 200 || status == 202 else { throw SendFailure(status: status, json: json) }
        if json?["pending"] as? Bool == true, let id = json?["pendingId"] as? String {
            return .held(pendingId: id, sendAt: (json?["sendAt"] as? String).flatMap(Self.instant))
        }
        return .sent(rejected: json?["rejected"] as? [String] ?? [])
    }

    /// Hands `message` to the server to leave at `date` (`mailSend.createScheduled`). `clientKey` is `SendKey`'s: a retry
    /// after a lost answer gets the first answer instead of a second scheduled copy. The server deletes the saved draft
    /// once the message is stored. A refusal, or no answer, is a `SendFailure`. `offline`: as for `send`.
    public func schedule(_ message: OutgoingMessage, at date: Date, timeZone: String, clientKey: String, offline: Bool = false) async throws {
        let files = message.files.map {
            Components.Schemas.UploadedAttachment(
                filename: $0.filename, content: $0.data.base64EncodedString(), contentType: $0.contentType,
                encoding: "base64")
        }
        let forwarded = Self.forwardedParts(message)
        let body = Components.Schemas.CreateScheduledBody(
            accountId: message.from.accountId,
            aliasId: message.from.aliasId,
            to: message.to,
            cc: message.cc.isEmpty ? nil : message.cc,
            bcc: message.bcc.isEmpty ? nil : message.bcc,
            subject: message.subject,
            body: message.body,
            bodyIsHtml: false,
            quotedBody: message.quotedBody,
            quotedBodyHtml: message.quotedBodyHtml,
            editedSignature: message.bodyHasSignature ? "" : nil,
            inReplyTo: message.inReplyTo,
            references: message.references,
            priority: message.priority == .normal ? nil : .init(rawValue: message.priority.rawValue),
            readReceipt: message.readReceipt ? true : nil,
            attachments: files.isEmpty ? nil : files,
            forwardedAttachments: forwarded.isEmpty ? nil : forwarded,
            sendAt: .init(date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))),
            timeZone: timeZone,
            clientKey: clientKey,
            draft: message.draft.map { .init(uid: Double($0.uid), folder: $0.folder, accountId: $0.accountId) }
        )
        let status: Int
        let data: Data
        do {
            (status, data) = try await rawJSON(
                .post, "/api/mail/scheduled", body: JSONEncoder().encode(body), operation: "mailSend_createScheduled")
        } catch PlimailError.unauthorized(let reason) {
            throw PlimailError.unauthorized(reason)
        } catch let error as CancellationError {
            throw error
        } catch {
            throw SendFailure(noAnswer: error, offlineBefore: offline)
        }
        guard status == 200 || status == 201 else {
            throw SendFailure(status: status, json: try? JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
    }

    /// Stops a held send. False when it had already left.
    public func cancelSend(pendingId: String) async throws -> Bool {
        try await signedIn {
            switch try await client.mailSendCancelSend(path: .init(id: pendingId)) {
            case .ok(let ok):
                let result = try ok.body.json
                return result.value1?.cancelled ?? result.value2?.cancelled ?? false
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Saves the composer as a draft in the account's Drafts folder, replacing `replacing` once the new copy is
    /// stored. Returns where the new copy is, or nil when the server could not tell its uid. The files are not
    /// sent: like the web composer, autosave waits while files are attached.
    public func saveDraft(_ message: OutgoingMessage, replacing previous: DraftPointer?) async throws -> DraftPointer? {
        let forwarded = Self.forwardedParts(message)
        let body = Components.Schemas.SaveDraftBody(
            accountId: message.from.accountId,
            aliasId: message.from.aliasId,
            to: .init(value2: message.to),
            cc: message.cc,
            bcc: message.bcc,
            subject: message.subject,
            body: message.body,
            bodyIsHtml: false,
            quotedBody: message.quotedBody,
            editedSignature: message.bodyHasSignature ? "" : nil,
            inReplyTo: message.inReplyTo,
            references: message.references,
            existingUid: previous.map { Double($0.uid) },
            existingFolder: previous?.folder,
            existingAccountId: previous?.accountId,
            forwardedAttachments: forwarded.isEmpty ? nil : forwarded
        )
        return try await signedIn {
            switch try await client.mailSendSaveDraft(body: .json(body)) {
            case .ok(let ok):
                let saved = try ok.body.json
                guard let uid = saved.uid, uid > 0, uid == uid.rounded() else { return nil }
                return DraftPointer(uid: Int(uid), folder: saved.folder, accountId: message.from.accountId)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .notFound(let r): throw PlimailError.rejected("notFound", message: try? r.body.json.error)
            case .unprocessableContent(let r):
                throw PlimailError.rejected("unprocessableContent", message: try? r.body.json.error)
            case .internalServerError(let r):
                throw PlimailError.rejected("internalServerError", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Deletes a saved draft (permanently: it is in the Drafts folder).
    public func deleteDraft(_ draft: DraftPointer) async throws {
        try await signedIn {
            let query = Operations.MailSendDeleteDraft.Input.Query(accountId: draft.accountId, folder: draft.folder)
            switch try await client.mailSendDeleteDraft(path: .init(uid: String(draft.uid)), query: query) {
            case .ok: return
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The server's search (`search.messages`): every account, or one account, or one mailbox. Newest first.
    public func search(_ text: String, accountId: String? = nil, mailboxPath: String? = nil, limit: Int = 50)
        async throws -> [MessageSummary]
    {
        let query = Operations.SearchMessages.Input.Query(
            q: text, accountId: accountId, folder: mailboxPath, limit: limit)
        return try await signedIn {
            let (output, signals) = try await withSignals { try await client.searchMessages(query: query) }
            switch output {
            case .ok(let ok): return signals.marked(try ok.body.json.messages.map(MessageSummary.init))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The search in one place: every folder of one account by default, one folder, or every account.
    public func search(_ text: String, in place: SearchPlace, limit: Int = 50) async throws -> [MessageSummary] {
        try await search(text, accountId: place.accountId, mailboxPath: place.mailboxPath, limit: limit)
    }

    // MARK: Agenda

    public func calendars() async throws -> [CalendarInfo] {
        try await signedIn {
            let (output, colors) = try await withEventColors { try await client.calendarListCalendars() }
            switch output {
            case .ok(let ok):
                return try ok.body.json.filter { $0.visible && !$0.ignored }.map {
                    CalendarInfo(
                        id: $0.id, accountId: $0.accountId, name: $0.displayName?.nilIfEmpty ?? $0.serverName.nilIfEmpty ?? $0.name, color: $0.color,
                        readOnly: $0.readOnly, eventColors: colors.eventColors[$0.id])
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The occurrences between two instants, sorted by start.
    public func events(from start: Date, to end: Date, timeZone: TimeZone = .current) async throws -> [CalendarEvent] {
        try await agenda(from: start, to: end, timeZone: timeZone).events
    }

    /// The same, saying whether some were left out; 400 days at most.
    public func agenda(from start: Date, to end: Date, timeZone: TimeZone = .current) async throws -> AgendaAnswer {
        let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let query = Operations.CalendarListEvents.Input.Query(
            from: start.formatted(iso), to: end.formatted(iso), tz: timeZone.identifier)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return try await signedIn {
            let (output, colors) = try await withEventColors { try await client.calendarListEvents(query: query) }
            switch output {
            case .ok(let ok):
                let body = try ok.body.json
                let events = body.events.compactMap { row -> CalendarEvent? in
                    var event = CalendarEvent(row, calendar: calendar)
                    event?.color = colors.colors[row.id]
                    return event
                }
                .sorted { ($0.allDay ? 0 : 1, $0.start) < ($1.allDay ? 0 : 1, $1.start) }
                return AgendaAnswer(events: events, truncated: body.truncated ?? false)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// `PlimailError.isAnswerBusy`: an earlier answer is still being sent.
    @discardableResult
    public func answer(eventId: String, _ answer: CalendarEvent.Answer) async throws -> EventMail {
        let status = Operations.CalendarReplyEvent.Input.Body.JsonPayload.StatusPayload(rawValue: answer.rawValue)!
        return try await signedIn {
            let body = Operations.CalendarReplyEvent.Input.Body.json(
                .init(status: status, lang: AppLanguage.current, timezone: TimeZone.current.identifier))
            switch try await client.calendarReplyEvent(path: .init(eventId: eventId), body: body) {
            case .ok(let ok):
                let done = try ok.body.json
                return EventMail(error: done.inviteError, code: done.inviteErrorCode)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .conflict(let r): throw PlimailError.answerConflict(try? r.body.json)
            case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The new event, by its id: its reminders are written after it. The app goes by `eventCreation`, which holds the `key` and knows
    /// what to do of a `CreateRefusal`.
    @discardableResult
    func create(_ event: NewEvent, key: String? = nil) async throws -> MadeEvent {
        let dates = event.apiDates()
        let body = Components.Schemas.CreateEventBody(
            calendarId: event.calendarId,
            lang: AppLanguage.current,
            timezone: event.allDay ? nil : TimeZone.current.identifier,
            summary: event.summary,
            location: event.location.nilIfEmpty,
            allDay: event.allDay,
            start: dates.start,
            end: dates.end
        )
        // On a new event null and absent are the same: nothing is sent for the calendar's colour.
        let change: NewEvent.ColorChange = event.colorChange == .calendar ? .unchanged : event.colorChange
        return try await signedIn {
            let (output, _) = try await withEventColors(change) {
                try await client.calendarCreateEvent(headers: .init(xIdempotencyKey: key), body: .json(body))
            }
            switch output {
            case .ok(let ok):
                let made = try ok.body.json
                return MadeEvent(id: made.eventId, mail: EventMail(error: made.inviteError, code: made.inviteErrorCode))
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw Self.eventRejection(try? r.body.json)
            case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
            case .conflict(let r): throw Self.creationConflict(try? r.body.json)
            // The calendar server did not answer, or it refused: only our server knows, and the next try learns it.
            case .badGateway: throw CreateRefusal.doubt
            // Switched off on this server: nothing was written.
            case .serviceUnavailable(let r) where (try? r.body.json.code) == .caldavReadOnly:
                throw PlimailError.rejected("writesOff", message: nil)
            case .serviceUnavailable: throw CreateRefusal.doubt
            case .undocumented(let status, _): throw Self.unexpected(status: status)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// A 409 of a creation: what became of its key, or another refusal.
    private static func creationConflict(_ body: Components.Schemas.CreateRefusedBody?) -> any Error {
        if let refusal = CreateRefusal(code: body?.code, id: body?.id) { return refusal }
        return PlimailError.rejected("conflict", message: body?.error)
    }

    /// An answer the contract does not have: a 5xx says nothing of what was done, a 4xx is a refusal.
    private static func unexpected(status: Int) -> any Error {
        if status >= 500 || status == 408 { return CreateRefusal.doubt }
        return PlimailError.rejected("refused", message: nil)
    }

    /// Rewrites an event with the form's values (the whole series for a recurring one).
    @discardableResult
    public func update(eventId: String, _ event: NewEvent) async throws -> EventMail {
        let dates = event.apiDates()
        let body = Components.Schemas.UpdateEventBody(
            lang: AppLanguage.current,
            timezone: event.allDay ? nil : TimeZone.current.identifier,
            summary: event.summary,
            location: event.location,
            allDay: event.allDay,
            start: dates.start,
            end: dates.end,
            calendarId: event.calendarId
        )
        return try await signedIn {
            let (output, _) = try await withEventColors(event.colorChange) {
                try await client.calendarUpdateEvent(path: .init(eventId: eventId), body: .json(body))
            }
            switch output {
            case .ok(let ok):
                let done = try ok.body.json
                return EventMail(error: done.inviteError, code: done.inviteErrorCode)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw Self.eventRejection(try? r.body.json)
            case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
            case .notFound(let r): throw PlimailError.rejected("notFound", message: try? r.body.json.error)
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            // Switched off on this server: nothing was written.
            case .serviceUnavailable(let r) where (try? r.body.json.code) == .caldavReadOnly:
                throw PlimailError.rejected("writesOff", message: nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// A 400 of a create or an update: `colorUnavailable` for a colour the calendar does not offer (any more).
    private static func eventRejection(_ failure: Components.Schemas.CodedError?) -> PlimailError {
        if failure?.code == "color_unavailable" {
            return .rejected(PlimailError.colorUnavailable, message: failure?.error)
        }
        if failure?.code == "other_account" {
            return .rejected(PlimailError.otherAccount, message: failure?.error)
        }
        return .rejected("badRequest", message: failure?.error)
    }

    @discardableResult
    public func deleteEvent(eventId: String) async throws -> EventMail {
        try await signedIn {
            let body = Operations.CalendarDeleteEvent.Input.Body.json(.init(lang: AppLanguage.current, timezone: TimeZone.current.identifier))
            switch try await client.calendarDeleteEvent(path: .init(eventId: eventId), body: body) {
            case .ok(let ok):
                let done = try ok.body.json
                return EventMail(error: done.inviteError, code: done.inviteErrorCode)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
            case .notFound(let r): throw PlimailError.rejected("notFound", message: try? r.body.json.error)
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            // Switched off on this server: nothing was written.
            case .serviceUnavailable(let r) where (try? r.body.json.code) == .caldavReadOnly:
                throw PlimailError.rejected("writesOff", message: nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Syncs every CalDAV account now.
    public func syncCalendars() async throws {
        try await signedIn {
            let accounts: [Components.Schemas.CalendarAccount]
            switch try await client.calendarListAccounts() {
            case .ok(let ok): accounts = try ok.body.json
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
            for account in accounts {
                switch try await client.calendarSyncAccount(path: .init(id: account.id)) {
                case .ok, .conflict: continue  // conflict: a sync of this account is already running
                case .unauthorized: throw PlimailError.unauthorized(nil)
                case let other: throw Self.rejection(other)
                }
            }
        }
    }

    // MARK: Contacts

    /// `collected`: nil for every contact, true for the collected ones only, false for the others.
    public func contacts(query: String? = nil, collected: Bool? = nil, limit: Int = 500) async throws
        -> (contacts: [Contact], total: Int)
    {
        let input = Operations.ContactsList.Input.Query(
            q: query?.nilIfEmpty, limit: limit, isAuto: collected.map { $0 ? "true" : "false" })
        return try await signedIn {
            switch try await client.contactsList(query: input) {
            case .ok(let ok):
                let page = try ok.body.json
                return (page.contacts.map(Contact.init), page.total)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The app goes by `contactCreation`, which holds the `key`.
    func create(_ contact: NewContact, key: String? = nil) async throws -> Contact {
        let email = contact.email.trimmingCharacters(in: .whitespaces)
        let phone = contact.phone.trimmingCharacters(in: .whitespaces)
        let input = Components.Schemas.ContactInput(
            displayName: contact.name.trimmingCharacters(in: .whitespaces).nilIfEmpty,
            emails: email.isEmpty ? nil : [.init(value: email, primary: true)],
            phones: phone.isEmpty ? nil : [.init(value: phone)],
            organization: contact.organization.trimmingCharacters(in: .whitespaces).nilIfEmpty
        )
        return try await signedIn {
            switch try await client.contactsCreate(headers: .init(xIdempotencyKey: key), body: .json(input)) {
            case .created(let created): return Contact(try created.body.json)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .conflict(let r): throw Self.creationConflict(try? r.body.json)
            case .serviceUnavailable: throw CreateRefusal.doubt
            case .undocumented(let status, _): throw Self.unexpected(status: status)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Saves the form over `original`. Only what the form changed is sent: a field left out keeps the server's
    /// value, with its kinds (home, cell...). A list that did change goes back whole: the others the contact has
    /// as they were, with their kinds, because a present list replaces the stored one.
    public func update(_ original: Contact, to edit: NewContact) async throws -> Contact {
        let name = edit.name.trimmingCharacters(in: .whitespaces)
        let email = edit.email.trimmingCharacters(in: .whitespaces)
        let phone = edit.phone.trimmingCharacters(in: .whitespaces)
        let organization = edit.organization.trimmingCharacters(in: .whitespaces)
        var input = Components.Schemas.ContactInput()
        if name != original.name { input.displayName = name }
        if email != (original.email ?? "") {
            let emails = (email.isEmpty ? [] : [email]) + original.otherEmails
            input.emails = emails.enumerated().map {
                .init(value: $0.element, _type: original.kinds["email:\($0.element)"], primary: $0.offset == 0)
            }
        }
        if phone != (original.phones.first ?? "") {
            let phones = (phone.isEmpty ? [] : [phone]) + original.phones.dropFirst()
            input.phones = phones.map { .init(value: $0, _type: original.kinds["phone:\($0)"]) }
        }
        if organization != (original.organization ?? "") { input.organization = organization }
        return try await patch(contactId: original.id, input)
    }

    /// Every field of the form, over a contact it made and whose content is not known.
    func rewrite(contactId: String, as contact: NewContact) async throws -> Contact {
        let email = contact.email.trimmingCharacters(in: .whitespaces)
        let phone = contact.phone.trimmingCharacters(in: .whitespaces)
        let input = Components.Schemas.ContactInput(
            displayName: contact.name.trimmingCharacters(in: .whitespaces),
            emails: email.isEmpty ? [] : [.init(value: email, primary: true)],
            phones: phone.isEmpty ? [] : [.init(value: phone)],
            organization: contact.organization.trimmingCharacters(in: .whitespaces))
        return try await patch(contactId: contactId, input)
    }

    private func patch(contactId: String, _ input: Components.Schemas.ContactInput) async throws -> Contact {
        try await signedIn {
            switch try await client.contactsUpdate(path: .init(id: contactId), body: .json(input)) {
            case .ok(let ok): return Contact(try ok.body.json)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .notFound(let r): throw PlimailError.rejected("notFound", message: try? r.body.json.error)
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func deleteContact(id: String) async throws {
        try await signedIn {
            switch try await client.contactsDelete(path: .init(id: id)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .notFound: return  // already gone
            case let other: throw Self.rejection(other)
            }
        }
    }

    // MARK: Settings

    public func sessions() async throws -> [DeviceSession] {
        try await signedIn {
            switch try await client.authSessions() {
            case .ok(let ok):
                return try ok.body.json.sessions.map {
                    DeviceSession(
                        id: $0.id, isCurrent: $0.current, lastSeen: Self.instant($0.lastSeenAt), userAgent: $0.userAgent,
                        ip: $0.ip)
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    static func instant(_ text: String) -> Date? {
        try? FlexibleISO8601Transcoder().decode(text)
    }
}

extension MessageDetail {
    init(_ row: Components.Schemas.MessageDetail) {
        let addresses = { (list: [Components.Schemas.MailAddress]?) in
            (list ?? []).map { MailAddress(name: $0.name, email: $0.email) }
        }
        self.init(
            id: row.id, accountId: row.accountId, accountEmail: row.accountEmail, folder: row.folder, uid: row.uid,
            messageId: row.messageId, inReplyTo: row.inReplyTo, references: row.threadReferences, subject: row.subject,
            from: row.fromEmail.map { MailAddress(name: row.fromName ?? "", email: $0) },
            to: addresses(row.toAddresses), cc: addresses(row.ccAddresses), replyTo: addresses(row.replyTo),
            date: row.date, isRead: row.isRead, isStarred: row.isStarred, labels: row.labels,
            listUnsubscribe: row.listUnsubscribe,
            unsubscribeState: row.unsubscribeState.flatMap { UnsubscribeState(rawValue: $0.rawValue) })
        threadId = row.threadId?.nilIfEmpty
        senderVerified = row.senderVerified
        deliveryAddresses = row.deliveryAddresses
    }
}

extension MessageBody {
    init(_ body: Components.Schemas.MessageBody) {
        self.init(
            html: body.html, text: body.text, darkCss: body.darkCss, lightOnly: body.lightOnly,
            attachments: body.attachments.map {
                Attachment(part: $0.part, filename: $0.filename, type: $0._type, size: Int($0.size))
            },
            remoteImagesBlocked: body.hasBlockedRemoteImages && body.remoteImagesBlocked,
            bcc: body.bccAddresses.map { MailAddress(name: $0.name, email: $0.email) },
            pgp: body.pgp.flatMap { PGPKind(rawValue: $0.rawValue) })
    }
}

extension CalendarEvent {
    init?(_ row: Components.Schemas.Occurrence, calendar: Calendar) {
        guard let start = Self.parseDate(row.start, allDay: row.allDay, calendar: calendar),
            let end = Self.parseDate(row.end, allDay: row.allDay, calendar: calendar)
        else { return nil }
        self.init(
            id: row.id, eventId: row.eventId, calendarId: row.calendarId, summary: row.summary,
            location: row.location, allDay: row.allDay, start: start, end: end, readOnly: row.readOnly,
            awaitsAnswer: !row.organizerIsMe && row.myStatus == "NEEDS-ACTION" && !row.readOnly,
            isRecurring: row.isRecurring)
    }
}

extension Contact {
    init(_ row: Components.Schemas.ContactListItem) {
        let emails = row.emails.map(\.value)
        let email = row.primaryEmail?.nilIfEmpty ?? emails.first
        let name = row.displayName?.nilIfEmpty
            ?? [row.firstName, row.lastName].compactMap { $0?.nilIfEmpty }.joined(separator: " ").nilIfEmpty
            ?? email ?? ""
        self.init(
            id: row.id, name: name, email: email, otherEmails: emails.filter { $0 != email },
            phones: row.phones.map(\.value), organization: row.organization?.nilIfEmpty, isCollected: row.isAuto,
            kinds: Dictionary(
                row.emails.compactMap { e in e._type.map { ("email:\(e.value)", $0) } }
                    + row.phones.compactMap { p in p._type.map { ("phone:\(p.value)", $0) } },
                uniquingKeysWith: { first, _ in first }))
    }

    init(_ row: Components.Schemas.Contact) {
        let emails = row.emails.map(\.value)
        let email = row.primaryEmail?.nilIfEmpty ?? emails.first
        let name = row.displayName?.nilIfEmpty
            ?? [row.firstName, row.lastName].compactMap { $0?.nilIfEmpty }.joined(separator: " ").nilIfEmpty
            ?? email ?? ""
        self.init(
            id: row.id, name: name, email: email, otherEmails: emails.filter { $0 != email },
            phones: row.phones.map(\.value), organization: row.organization?.nilIfEmpty, isCollected: row.isAuto,
            kinds: Dictionary(
                row.emails.compactMap { e in e._type.map { ("email:\(e.value)", $0) } }
                    + row.phones.compactMap { p in p._type.map { ("phone:\(p.value)", $0) } },
                uniquingKeysWith: { first, _ in first }))
    }
}

extension MessageSummary {
    init(_ row: Components.Schemas.SearchResult) {
        self.init(
            id: row.id, accountId: row.accountId, subject: row.subject, fromName: row.fromName, fromEmail: row.fromEmail,
            date: row.date, snippet: row.snippet, isRead: row.isRead, isStarred: row.isStarred,
            hasAttachments: row.hasAttachments, to: Self.addresses(row.toAddresses), labels: row.labels,
            senderVerified: row.senderVerified, folder: row.folder)
    }
}
