public import Foundation
import HTTPTypes
internal import OpenAPIRuntime

// What the Tâches screen reads and writes (specs/api/tasks.md). Fetched by hand rather than through the generated
// client: an update must be able to say `null` (clear the due date, the notes), which the generated optional
// fields cannot, and the screen needs fields (`etag`, `uid`, `parentUid`, `readOnly`) the widgets' model leaves out.

/// A task list with what the screen shows of it.
public struct TaskListSummary: Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    /// `#rrggbb`, when the server keeps one.
    public var color: String?
    public var accountName: String
    public var readOnly: Bool

    public init(id: String, name: String, color: String?, accountName: String, readOnly: Bool) {
        self.id = id
        self.name = name
        self.color = color
        self.accountName = accountName
        self.readOnly = readOnly
    }
}

/// A due date as the API writes it: `YYYY-MM-DD` when `dateOnly`, else `YYYY-MM-DDTHH:MM:SS` with `Z` or a `tzid`.
public struct TaskDue: Sendable, Equatable {
    public var value: String
    public var dateOnly: Bool
    public var tzid: String?

    public init(value: String, dateOnly: Bool, tzid: String? = nil) {
        self.value = value
        self.dateOnly = dateOnly
        self.tzid = tzid
    }

    /// The whole day `date` falls on, in `calendar`'s zone.
    public static func day(_ date: Date, calendar: Calendar = .current) -> TaskDue {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        let text = String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
        return TaskDue(value: text, dateOnly: true)
    }

    public func date(calendar: Calendar = .current) -> Date? {
        TodoItem.date(value, dateOnly: dateOnly, tzid: tzid, calendar: calendar)
    }
}

/// A task with everything the screen edits.
public struct TaskEntry: Sendable, Equatable, Identifiable {
    public var id: String
    public var listId: String
    public var etag: String?
    public var uid: String
    public var title: String
    public var notes: String?
    public var due: TaskDue?
    public var isDone: Bool
    public var priority: Int?
    public var parentUid: String?
    public var rrule: String?

    public init(
        id: String, listId: String, etag: String?, uid: String, title: String, notes: String?, due: TaskDue?,
        isDone: Bool, priority: Int?, parentUid: String?, rrule: String?
    ) {
        self.id = id
        self.listId = listId
        self.etag = etag
        self.uid = uid
        self.title = title
        self.notes = notes
        self.due = due
        self.isDone = isDone
        self.priority = priority
        self.parentUid = parentUid
        self.rrule = rrule
    }
}

/// The fields of a task to change; a field left out keeps its value. A double optional says `null` with `.some(nil)`.
public struct TaskPatch: Sendable, Equatable {
    public var title: String?
    public var notes: String??
    public var due: TaskDue??
    public var isDone: Bool?

    public init(title: String? = nil, notes: String?? = nil, due: TaskDue?? = nil, isDone: Bool? = nil) {
        self.title = title
        self.notes = notes
        self.due = due
        self.isDone = isDone
    }
}

extension PlimailClient {
    /// Whether the user turned the Tâches screen on (Réglages on the web; off by default).
    public func tasksEnabled() async throws -> Bool {
        try await signedIn {
            switch try await client.authGetPreferences() {
            case .ok(let ok): return try ok.body.json.tasksEnabled == true
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case let other: throw Self.rejection(other)
            }
        }
    }

    public func taskLists() async throws -> [TaskListSummary] {
        let json = try await taskCall(.get, "/api/tasks/lists", operation: "tasks_listLists")
        return (json["lists"] as? [[String: Any]] ?? []).compactMap { list in
            guard let id = list["id"] as? String, let name = list["name"] as? String else { return nil }
            return TaskListSummary(
                id: id, name: name, color: list["color"] as? String,
                accountName: list["accountName"] as? String ?? "", readOnly: list["readOnly"] as? Bool ?? false)
        }
    }

    public func taskEntries(listId: String) async throws -> [TaskEntry] {
        let json = try await taskCall(
            .get, "/api/tasks/lists/\(Self.queryEscape(listId))/tasks", operation: "tasks_listTasks")
        return (json["tasks"] as? [[String: Any]] ?? []).compactMap(Self.taskEntry)
    }

    public func createTask(listId: String, title: String, due: TaskDue? = nil, notes: String? = nil) async throws
        -> TaskEntry
    {
        var body: [String: Any] = ["summary": title]
        if let due { body["due"] = Self.taskDueJSON(due) }
        if let notes, !notes.isEmpty { body["description"] = notes }
        let json = try await taskCall(
            .post, "/api/tasks/lists/\(Self.queryEscape(listId))/tasks", body: body, operation: "tasks_createTask")
        guard let entry = Self.taskEntry(json) else { throw PlimailError.rejected("badTask", message: nil) }
        return entry
    }

    public func updateTask(_ task: TaskEntry, _ patch: TaskPatch) async throws -> TaskEntry {
        var body: [String: Any] = ["etag": task.etag ?? ""]
        if let title = patch.title { body["summary"] = title }
        if let notes = patch.notes { body["description"] = notes ?? NSNull() }
        if let due = patch.due { body["due"] = due.map(Self.taskDueJSON) ?? NSNull() }
        if let isDone = patch.isDone { body["status"] = isDone ? "COMPLETED" : "NEEDS-ACTION" }
        let json = try await taskCall(
            .put, "/api/tasks/items/\(Self.queryEscape(task.id))", body: body, operation: "tasks_updateTask")
        guard let entry = Self.taskEntry(json) else { throw PlimailError.rejected("badTask", message: nil) }
        return entry
    }

    /// Ticks a task; a repeating one comes back open, with its next due date.
    public func completeTask(_ task: TaskEntry) async throws -> TaskEntry {
        let json = try await taskCall(
            .post, "/api/tasks/items/\(Self.queryEscape(task.id))/complete", body: ["etag": task.etag ?? ""],
            operation: "tasks_completeTask")
        guard let entry = Self.taskEntry(json) else { throw PlimailError.rejected("badTask", message: nil) }
        return entry
    }

    public func deleteTask(_ task: TaskEntry) async throws {
        _ = try await taskCall(
            .delete,
            "/api/tasks/items/\(Self.queryEscape(task.id))?etag=\(Self.queryEscape(task.etag ?? ""))",
            operation: "tasks_deleteTask")
    }

    static func taskDueJSON(_ due: TaskDue) -> [String: Any] {
        var json: [String: Any] = ["value": due.value, "dateOnly": due.dateOnly]
        if let tzid = due.tzid { json["tzid"] = tzid }
        return json
    }

    static func taskEntry(_ json: [String: Any]) -> TaskEntry? {
        guard let id = json["id"] as? String, let listId = json["listId"] as? String,
            let title = json["summary"] as? String
        else { return nil }
        var due: TaskDue?
        if let raw = json["due"] as? [String: Any], let value = raw["value"] as? String {
            due = TaskDue(value: value, dateOnly: raw["dateOnly"] as? Bool ?? false, tzid: raw["tzid"] as? String)
        }
        let status = json["status"] as? String
        return TaskEntry(
            id: id, listId: listId, etag: json["etag"] as? String, uid: json["uid"] as? String ?? id,
            title: title, notes: (json["description"] as? String)?.nilIfEmpty, due: due,
            isDone: status == "COMPLETED" || status == "CANCELLED", priority: json["priority"] as? Int,
            parentUid: (json["parentUid"] as? String)?.nilIfEmpty, rrule: (json["rrule"] as? String)?.nilIfEmpty)
    }

    private func taskCall(
        _ method: HTTPRequest.Method, _ path: String, body: [String: Any]? = nil, operation: String
    ) async throws -> [String: Any] {
        let payload = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        let (status, data) = try await signedIn { () async throws -> (Int, Data) in
            var request = HTTPRequest(method: method, scheme: nil, authority: nil, path: path)
            request.headerFields[.accept] = "application/json"
            if payload != nil { request.headerFields[.contentType] = "application/json" }
            let (response, responseBody) = try await AuthMiddleware(store: store).intercept(
                request, body: payload.map { HTTPBody($0) }, baseURL: serverURL, operationID: operation
            ) { request, body, baseURL in
                try await transport.send(request, body: body, baseURL: baseURL, operationID: operation)
            }
            var data = Data()
            if let responseBody { data = try await Data(collecting: responseBody, upTo: 8 << 20) }
            if response.status.code == 401 { throw PlimailError.unauthorized(nil) }
            return (response.status.code, data)
        }
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard (200..<300).contains(status) else {
            let name = status == 409 ? "conflict" : status == 429 ? "tooManyRequests" : "status\(status)"
            throw PlimailError.rejected(name, message: json["error"] as? String)
        }
        return json
    }
}
