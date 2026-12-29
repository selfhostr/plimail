public import Foundation

// The reminders of events and the invitations waiting for an answer.

extension PlimailClient {
    /// Every reminder of an event (an occurrence's own when `recurrenceId` names an exception), read when its form
    /// opens: the occurrences the agenda lists carry only the first.
    public func eventReminders(eventId: String, recurrenceId: String? = nil) async throws -> [EventReminder] {
        try await signedIn {
            switch try await client.calendarGetEventReminders(
                path: .init(eventId: eventId), query: .init(recurrenceId: recurrenceId))
            {
            case .ok(let ok): return try ok.body.json.reminders.compactMap(EventReminder.init)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .notFound(let r): throw PlimailError.rejected("notFound", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Replaces the reminders of an event: `all` for the whole series (what the form edits), `this` for one occurrence.
    public func setEventReminders(
        eventId: String, _ reminders: [EventReminder], scope: String = "all", recurrenceId: String? = nil
    ) async throws {
        let body = Operations.CalendarSetEventReminders.Input.Body.JsonPayload(
            reminders: reminders.prefix(EventReminder.maximum).map(\.wire), scope: scope,
            recurrenceId: scope == "all" ? nil : recurrenceId)
        try await signedIn {
            switch try await client.calendarSetEventReminders(path: .init(eventId: eventId), body: .json(body)) {
            case .ok: return
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .forbidden(let r): throw PlimailError.rejected("forbidden", message: try? r.body.json.error)
            case .notFound(let r): throw PlimailError.rejected("notFound", message: try? r.body.json.error)
            case .conflict(let r): throw PlimailError.rejected("conflict", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The reminders a new event of each calendar starts with, by calendar id; a calendar without any is absent.
    public func reminderDefaults() async throws -> [String: [EventReminder]] {
        try await signedIn {
            switch try await client.calendarListReminderDefaults() {
            case .ok(let ok):
                return Dictionary(
                    try ok.body.json.defaults.map { ($0.calendarId, $0.reminders.compactMap(EventReminder.init)) },
                    uniquingKeysWith: { first, _ in first })
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The reminders due between two instants (at most 31 days apart), every one of every occurrence, by due time.
    public func dueReminders(from start: Date, to end: Date, timeZone: TimeZone = .current) async throws -> [DueReminder] {
        let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let query = Operations.CalendarDueReminders.Input.Query(
            from: start.formatted(iso), to: end.formatted(iso), tz: timeZone.identifier)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return try await signedIn {
            switch try await client.calendarDueReminders(query: query) {
            case .ok(let ok):
                return try ok.body.json.reminders.compactMap { DueReminder($0, calendar: calendar) }
                    .sorted { ($0.at, $0.key) < ($1.at, $1.key) }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The invitations not answered yet, from mail and from the calendars, the soonest first.
    public func pendingInvitations() async throws -> [PendingInvitation] {
        try await signedIn {
            switch try await client.calendarListInvitations() {
            case .ok(let ok):
                return try ok.body.json.invitations.filter { $0.status == .needsAction }
                    .compactMap(PendingInvitation.init)
                    .sorted { $0.start < $1.start }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// Answers an invitation: the server writes the answer in the calendar and mails it to the organizer.
    /// `PlimailError.isAnswerBusy`: an earlier answer is still being sent.
    @discardableResult
    public func reply(to invitation: PendingInvitation, _ answer: CalendarEvent.Answer) async throws -> EventMail {
        let status = Operations.CalendarReplyInvitation.Input.Body.JsonPayload.StatusPayload(rawValue: answer.rawValue)!
        let body = Operations.CalendarReplyInvitation.Input.Body.JsonPayload(
            uid: invitation.uid, recurrenceId: invitation.recurrenceId, status: status,
            calendarId: invitation.calendarId, lang: AppLanguage.current, timezone: TimeZone.current.identifier)
        return try await signedIn {
            switch try await client.calendarReplyInvitation(body: .json(body)) {
            case .ok(let ok):
                let done = try ok.body.json
                return EventMail(error: done.inviteError, code: done.inviteErrorCode)
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .badRequest(let r): throw PlimailError.rejected("badRequest", message: try? r.body.json.error)
            case .notFound(let r): throw PlimailError.rejected("notFound", message: try? r.body.json.error)
            case .conflict(let r): throw PlimailError.answerConflict(try? r.body.json)
            case let other: throw Self.rejection(other)
            }
        }
    }
}

extension EventReminder {
    init?(_ wire: Components.Schemas.Reminder) {
        switch wire {
        case .relative(let r): self = .before(minutes: r.minutes)
        case .absolute(let r):
            guard let date = PlimailClient.instant(r.at) else { return nil }
            self = .at(date)
        }
    }

    var wire: Components.Schemas.Reminder {
        switch self {
        case .before(let minutes):
            .relative(.init(kind: .relative, minutes: min(max(minutes, 0), Self.maximumMinutes)))
        case .at(let date):
            .absolute(.init(kind: .absolute, at: date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))))
        }
    }
}

extension DueReminder {
    init?(_ row: Components.Schemas.DueReminder, calendar: Calendar) {
        guard let start = CalendarEvent.parseDate(row.start, allDay: row.allDay, calendar: calendar),
            let end = CalendarEvent.parseDate(row.end, allDay: row.allDay, calendar: calendar),
            let at = PlimailClient.instant(row.at)
        else { return nil }
        self.init(
            key: row.key, eventId: row.eventId, calendarId: row.calendarId, recurrenceId: row.recurrenceId,
            summary: row.summary, location: row.location, allDay: row.allDay, start: start, end: end, at: at)
    }
}

extension PendingInvitation {
    init?(_ row: Components.Schemas.PendingInvitation) {
        guard let start = CalendarEvent.parseDate(row.start, allDay: row.allDay),
            let end = CalendarEvent.parseDate(row.end, allDay: row.allDay)
        else { return nil }
        self.init(
            key: row.key, uid: row.uid, recurrenceId: row.recurrenceId, summary: row.summary, location: row.location,
            allDay: row.allDay, start: start, end: end, organizerName: row.organizer.name,
            organizerEmail: row.organizer.email, calendarId: row.calendarId, isRecurring: row.isRecurring)
    }
}
