import Observation
import PlimailKit
import SwiftUI

/// The Tâches tab, as the web's Tâches screen: the lists of the user's CalDAV accounts and their tasks, ticked,
/// added, edited (title, due date, notes) and deleted. Tasks are read live from CalDAV, so what is shown is what
/// this model last read or wrote; every write goes to the server and the widgets read the tasks again after it.
@MainActor @Observable
final class TasksModel {
    let store: MailStore
    var app: AppModel?
    var lists: [TaskListSummary] = []
    var tasks: [TaskEntry] = []
    /// The lists that could not be read, by name: the others are shown, and the screen says so.
    var failedLists: [String] = []
    var loaded = false
    var failed = false
    /// Deleted tasks that "Annuler" can still bring back.
    var hidden: Set<String> = []
    var busy: Set<String> = []

    init(store: MailStore) { self.store = store }

    var writableLists: [TaskListSummary] { lists.filter { !$0.readOnly } }

    func list(_ id: String) -> TaskListSummary? { lists.first { $0.id == id } }

    func isReadOnly(_ task: TaskEntry) -> Bool { list(task.listId)?.readOnly ?? false }

    func load() async {
        guard store.sample == nil else {
            loaded = true
            return
        }
        do {
            let found = try await store.client.taskLists()
            var all: [TaskEntry] = []
            var bad: [String] = []
            for list in found {
                do {
                    all += try await store.client.taskEntries(listId: list.id)
                } catch {
                    if case PlimailError.unauthorized = error { throw error }
                    if error is CancellationError { throw error }
                    bad.append(list.name)
                }
            }
            lists = found
            tasks = all
            failedLists = bad
            failed = false
        } catch {
            if let text = message(error) {
                if lists.isEmpty && tasks.isEmpty { failed = true } else { store.show(text, isError: true) }
            }
        }
        loaded = true
    }

    private func message(_ error: any Error) -> String? {
        if case PlimailError.rejected(let name, _) = error, name == "conflict" {
            return String(localized: "Cette tâche a changé sur le serveur : la liste est rechargée.")
        }
        return app?.failure(error)
    }

    private func fail(_ error: any Error) async {
        if let text = message(error) { store.show(text, isError: true) }
        if case PlimailError.rejected(let name, _) = error, name == "conflict" { await load() }
    }

    private func replace(_ task: TaskEntry) {
        guard let index = tasks.firstIndex(where: { $0.id == task.id }) else { return }
        tasks[index] = task
    }

    private func changed() { WidgetFeed.shared.tasksChanged() }

    /// Ticks a task, or opens it again when it was done. The server decides what a repeating task becomes.
    func toggle(_ task: TaskEntry) async {
        guard store.requireOnline(), !busy.contains(task.id), !isReadOnly(task) else { return }
        busy.insert(task.id)
        defer { busy.remove(task.id) }
        do {
            if task.isDone {
                replace(try await store.client.updateTask(task, TaskPatch(isDone: false)))
            } else {
                let saved = try await store.client.completeTask(task)
                replace(saved)
                store.show(
                    String(localized: "Tâche terminée"),
                    undo: { [weak self] in Task { await self?.reopen(saved, before: task) } })
            }
            changed()
        } catch {
            await fail(error)
        }
    }

    /// "Annuler" after a tick: open the task again, and put back the due date a repeating task moved on.
    private func reopen(_ saved: TaskEntry, before: TaskEntry) async {
        var patch = TaskPatch(isDone: false)
        if saved.due != before.due, before.due != nil { patch.due = .some(before.due) }
        do {
            replace(try await store.client.updateTask(saved, patch))
            changed()
        } catch {
            await fail(error)
        }
    }

    func create(listId: String, title: String, due: TaskDue?, notes: String?) async -> Bool {
        guard store.requireOnline() else { return false }
        do {
            let saved = try await store.client.createTask(listId: listId, title: title, due: due, notes: notes)
            tasks.append(saved)
            changed()
            return true
        } catch {
            await fail(error)
            return false
        }
    }

    func update(_ task: TaskEntry, _ patch: TaskPatch) async -> Bool {
        guard store.requireOnline() else { return false }
        do {
            replace(try await store.client.updateTask(task, patch))
            changed()
            return true
        } catch {
            await fail(error)
            return false
        }
    }

    /// The task and its subtasks leave the list now; the server hears of it once the toast has gone.
    func remove(_ task: TaskEntry) {
        guard store.requireOnline() else { return }
        let doomed = [task] + tasks.filter { $0.listId == task.listId && $0.parentUid == task.uid }
        let ids = Set(doomed.map(\.id))
        hidden.formUnion(ids)
        store.show(
            String(localized: "Tâche supprimée"),
            undo: { [weak self] in self?.hidden.subtract(ids) },
            commit: { [weak self] in await self?.commitDelete(doomed) })
    }

    private func commitDelete(_ doomed: [TaskEntry]) async {
        var failure: (any Error)?
        for task in doomed {
            do {
                try await store.client.deleteTask(task)
                tasks.removeAll { $0.id == task.id }
            } catch {
                failure = error
            }
            hidden.remove(task.id)
        }
        changed()
        if let failure { await fail(failure) }
    }
}

struct TasksView: View {
    @Environment(AppModel.self) private var app
    @State private var model: TasksModel
    @State private var filter: String?
    @State private var showDone = false
    @State private var sheet: TaskSheet?

    init(store: MailStore) {
        _model = State(initialValue: TasksModel(store: store))
    }

    struct TaskSheet: Identifiable {
        let id = UUID()
        let task: TaskEntry?
    }

    private struct Row: Identifiable {
        let task: TaskEntry
        let indented: Bool
        var id: String { task.id }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            list
        }
        .background(Color.canvas.ignoresSafeArea())
        .task {
            model.app = app
            await model.load()
        }
        .sheet(item: $sheet) { item in
            TaskEditSheet(model: model, task: item.task, defaultListId: filter)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                ScreenTitle(text: String(localized: "Tâches"))
                Spacer()
                if !model.writableLists.isEmpty {
                    IconButton(symbol: "plus", label: String(localized: "Nouvelle tâche")) { sheet = TaskSheet(task: nil) }
                        .padding(.trailing, -10)
                        .accessibilityIdentifier("newTaskButton")
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    FilterChip(title: String(localized: "Toutes"), selected: filter == nil, height: 30) { filter = nil }
                    ForEach(model.lists) { list in
                        FilterChip(title: list.name, selected: filter == list.id, height: 30) { filter = list.id }
                    }
                    FilterChip(title: String(localized: "Terminées"), selected: showDone, height: 30) { showDone.toggle() }
                        .accessibilityIdentifier("filter-done")
                }
            }
            if !model.failedLists.isEmpty {
                Text("Impossible de lire : \(model.failedLists.joined(separator: ", "))")
                    .plimailFont(13)
                    .foregroundStyle(Color.warningInk)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    private var rows: [Row] {
        let visible = model.tasks.filter {
            (filter == nil || $0.listId == filter) && (showDone || !$0.isDone) && !model.hidden.contains($0.id)
        }
        let uids = Set(visible.map(\.uid))
        func isFirst(_ a: TaskEntry, _ b: TaskEntry) -> Bool {
            if a.isDone != b.isDone { return !a.isDone }
            switch (a.due?.date(), b.due?.date()) {
            case let (x?, y?) where x != y: return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending
            }
        }
        var children: [String: [TaskEntry]] = [:]
        var top: [TaskEntry] = []
        for task in visible {
            if let parent = task.parentUid, uids.contains(parent) {
                children[parent, default: []].append(task)
            } else {
                top.append(task)
            }
        }
        var result: [Row] = []
        for task in top.sorted(by: isFirst) {
            result.append(Row(task: task, indented: false))
            for child in (children[task.uid] ?? []).sorted(by: isFirst) {
                result.append(Row(task: child, indented: true))
            }
        }
        return result
    }

    private var list: some View {
        List {
            ForEach(rows) { row in
                TaskRow(
                    task: row.task, indented: row.indented,
                    listName: filter == nil && model.lists.count > 1 ? model.list(row.task.listId)?.name : nil,
                    tint: model.list(row.task.listId)?.color,
                    readOnly: model.isReadOnly(row.task),
                    toggle: { Task { await model.toggle(row.task) } }
                )
                .onTapGesture { sheet = TaskSheet(task: row.task) }
                .accessibilityAction(named: Text("Modifier")) { sheet = TaskSheet(task: row.task) }
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    if !model.isReadOnly(row.task) {
                        Button(role: .destructive) {
                            model.remove(row.task)
                        } label: {
                            Text("Supprimer")
                        }
                    }
                }
                .listRowStyle()
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 0)
        .refreshable { await model.load() }
        .overlay {
            if !model.loaded {
                ProgressView().tint(Color.ink2)
            } else if model.failed {
                EmptyState(
                    text: String(localized: "Impossible de charger les tâches."), symbol: "exclamationmark.triangle"
                ) {
                    Task { await model.load() }
                }
            } else if rows.isEmpty {
                EmptyState(text: String(localized: "Aucune tâche."), symbol: "checkmark.circle")
            }
        }
    }
}

private struct TaskRow: View {
    let task: TaskEntry
    let indented: Bool
    let listName: String?
    let tint: String?
    let readOnly: Bool
    let toggle: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: toggle) {
                Image(systemName: task.isDone ? "checkmark.circle.fill" : "circle")
                    .plimailFont(24, weight: .light)
                    .foregroundStyle(task.isDone ? Color.ink3 : EventTint(hex: tint).solid)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(readOnly)
            .accessibilityLabel(task.isDone ? Text("Rouvrir") : Text("Terminer"))
            VStack(alignment: .leading, spacing: 2) {
                Text(task.title)
                    .strikethrough(task.isDone)
                    .plimailFont(16)
                    .foregroundStyle(task.isDone ? Color.ink3 : Color.ink)
                    .multilineTextAlignment(.leading)
                if let detail {
                    Text(detail.text)
                        .plimailFont(13)
                        .foregroundStyle(detail.late && !task.isDone ? Color.warningInk : Color.ink2)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, indented ? 44 : 8)
        .padding(.trailing, 16)
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    /// The due date (and the list when every list is shown), in one line.
    private var detail: (text: String, late: Bool)? {
        var parts: [String] = []
        var late = false
        if let due = task.due, let date = due.date() {
            let calendar = Calendar.current
            let day: String
            if calendar.isDateInToday(date) {
                day = String(localized: "Aujourd'hui")
            } else if calendar.isDateInTomorrow(date) {
                day = String(localized: "Demain")
            } else {
                day = date.formatted(.dateTime.day().month(.abbreviated))
            }
            parts.append(due.dateOnly ? day : day + " " + date.formatted(date: .omitted, time: .shortened))
            late = due.dateOnly ? date < calendar.startOfDay(for: .now) : date < .now
        }
        if let listName { parts.append(listName) }
        return parts.isEmpty ? nil : (parts.joined(separator: " · "), late)
    }
}

/// A task's form: the title, the due date and the notes, and for a new task its list. An existing task offers
/// "Supprimer" too. Only what changed is sent.
private struct TaskEditSheet: View {
    let model: TasksModel
    let task: TaskEntry?
    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var notes: String
    @State private var hasDue: Bool
    @State private var dueDate: Date
    @State private var listId: String
    @State private var saving = false

    init(model: TasksModel, task: TaskEntry?, defaultListId: String?) {
        self.model = model
        self.task = task
        let due = task?.due?.date()
        _title = State(initialValue: task?.title ?? "")
        _notes = State(initialValue: task?.notes ?? "")
        _hasDue = State(initialValue: due != nil)
        _dueDate = State(initialValue: due ?? .now)
        let writable = model.writableLists
        let preferred = writable.first { $0.id == defaultListId } ?? writable.first
        _listId = State(initialValue: task?.listId ?? preferred?.id ?? "")
    }

    private var readOnly: Bool { task.map(model.isReadOnly) ?? false }

    private var canSave: Bool {
        !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !listId.isEmpty && !readOnly
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Titre", text: $title)
                        .accessibilityIdentifier("taskTitleField")
                    TextField("Notes", text: $notes, axis: .vertical)
                        .lineLimit(3...8)
                }
                Section {
                    Toggle("Échéance", isOn: $hasDue)
                    if hasDue {
                        DatePicker("Date", selection: $dueDate, displayedComponents: .date)
                    }
                    if task == nil, model.writableLists.count > 1 {
                        Picker("Liste", selection: $listId) {
                            ForEach(model.writableLists) { Text($0.name).tag($0.id) }
                        }
                    }
                }
                if let task, !readOnly {
                    Section {
                        Button("Supprimer la tâche", role: .destructive) {
                            dismiss()
                            model.remove(task)
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Color.canvas)
            .navigationTitle(task == nil ? "Nouvelle tâche" : "Modifier la tâche")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(task == nil ? "Ajouter" : "Enregistrer") { Task { await save() } }
                        .disabled(saving || !canSave)
                        .accessibilityIdentifier("saveTaskButton")
                }
            }
        }
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
    }

    private func save() async {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        saving = true
        defer { saving = false }
        let saved: Bool
        if let task {
            var patch = TaskPatch()
            if name != task.title { patch.title = name }
            if text != (task.notes ?? "") {
                let value: String? = text.isEmpty ? nil : text
                patch.notes = .some(value)
            }
            let before = task.due?.date()
            let unchanged = hasDue == (before != nil) && (!hasDue || before.map { Calendar.current.isDate($0, inSameDayAs: dueDate) } == true)
            if !unchanged {
                let value: TaskDue? = hasDue ? TaskDue.day(dueDate) : nil
                patch.due = .some(value)
            }
            saved = patch == TaskPatch() ? true : await model.update(task, patch)
        } else {
            saved = await model.create(
                listId: listId, title: name, due: hasDue ? TaskDue.day(dueDate) : nil, notes: text.isEmpty ? nil : text)
        }
        if saved { dismiss() }
    }
}
