public import Foundation

extension PlimailClient {
    /// The task lists of the user's CalDAV accounts. An account that could not be read is left out
    /// (`tasks.listLists` lists it under `errors`).
    public func todoLists() async throws -> [TodoList] {
        try await signedIn {
            switch try await client.tasksListLists() {
            case .ok(let ok):
                return try ok.body.json.lists.map { TodoList(id: $0.id, name: $0.name, color: $0.color) }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }

    /// The tasks of one list, read live from its CalDAV server.
    public func todos(listId: String, calendar: Calendar = .current) async throws -> [TodoItem] {
        try await signedIn {
            switch try await client.tasksListTasks(path: .init(id: listId)) {
            case .ok(let ok):
                return try ok.body.json.tasks.map { task in
                    let status = task.status.rawValue
                    let due = task.due.flatMap {
                        TodoItem.date($0.value, dateOnly: $0.dateOnly, tzid: $0.tzid, calendar: calendar)
                    }
                    return TodoItem(
                        id: task.id, listId: task.listId, title: task.summary, due: due,
                        dueIsDay: due != nil && task.due?.dateOnly == true,
                        isOpen: status != "COMPLETED" && status != "CANCELLED", priority: task.priority)
                }
            case .unauthorized: throw PlimailError.unauthorized(nil)
            case .notFound: throw PlimailError.rejected("notFound", message: nil)
            case .tooManyRequests(let r): throw PlimailError.rejected("tooManyRequests", message: try? r.body.json.error)
            case let other: throw Self.rejection(other)
            }
        }
    }
}
