package io.selfhostr.plimail.feature.tasks

import io.selfhostr.plimail.api.endpoints.TasksApi
import io.selfhostr.plimail.api.models.TaskInputBody
import io.selfhostr.plimail.api.models.TaskItem
import io.selfhostr.plimail.api.models.TaskStatus
import io.selfhostr.plimail.api.models.TaskInputBodyStart
import io.selfhostr.plimail.api.models.TasksCompleteTask200ResponseStart
import io.selfhostr.plimail.api.models.TasksCompleteTaskRequest
import io.selfhostr.plimail.api.models.TasksUpdateTaskRequest
import io.selfhostr.plimail.api.models.TasksUpdateTaskRequestStart
import io.selfhostr.plimail.core.network.Patch
import io.selfhostr.plimail.core.network.bodyOrThrow
import javax.inject.Inject

/** The lists, and the accounts whose lists could not be read: those are named, the others are shown. */
data class TaskListsResult(val lists: List<TaskList>, val failedAccounts: List<String>)

/** `/api/tasks/...` through the generated client, in the screen's own types. */
class TasksRepository @Inject constructor(private val api: TasksApi) {
    suspend fun lists(): TaskListsResult {
        val body = api.tasksListLists().bodyOrThrow()
        return TaskListsResult(
            lists = body.lists.map { TaskList(it.id, it.name, it.color, it.accountName, it.readOnly) },
            failedAccounts = body.errors.map { it.accountName },
        )
    }

    suspend fun tasks(listId: String): List<TaskEntry> = api.tasksListTasks(listId).bodyOrThrow().tasks.map { it.toEntry() }

    suspend fun create(listId: String, title: String, due: TaskDue?, notes: String?): TaskEntry =
        api.tasksCreateTask(listId, TaskInputBody(summary = title, due = due?.let(::wireCreate), description = notes)).bodyOrThrow().toEntry()

    /** Only what [patch] holds is sent; `null` for the notes or the due date clears them. */
    suspend fun update(task: TaskEntry, patch: TaskPatch): TaskEntry =
        api.tasksUpdateTask(
            task.id,
            TasksUpdateTaskRequest(
                etag = task.etag.orEmpty(),
                summary = patch.title,
                description = patch.notes?.let { Patch.of(it.value) } ?: Patch.Absent,
                due = patch.due?.let { Patch.of(it.value?.let(::wire)) } ?: Patch.Absent,
                status = patch.done?.let { if (it) TaskStatus.COMPLETED else TaskStatus.NEEDS_ACTION },
            ),
        ).bodyOrThrow().toEntry()

    /** Ticks a task; a repeating one comes back open, with its next due date. */
    suspend fun complete(task: TaskEntry): TaskEntry =
        api.tasksCompleteTask(task.id, TasksCompleteTaskRequest(task.etag.orEmpty())).bodyOrThrow().let {
            // A task plus `advanced` (a repeating task moved on): the same fields.
            entry(it.id, it.listId, it.etag, it.uid, it.summary, it.description, it.due, it.status, it.parentUid, it.rrule)
        }

    suspend fun delete(task: TaskEntry) {
        api.tasksDeleteTask(task.id, task.etag.orEmpty()).bodyOrThrow()
    }

    private fun wire(due: TaskDue) = TasksUpdateTaskRequestStart(due.value, due.dateOnly, due.tzid)
    private fun wireCreate(due: TaskDue) = TaskInputBodyStart(due.value, due.dateOnly, due.tzid)

    private fun TaskItem.toEntry() = entry(id, listId, etag, uid, summary, description, due, status, parentUid, rrule)

    private fun entry(
        id: String, listId: String, etag: String?, uid: String, summary: String, description: String?,
        due: TasksCompleteTask200ResponseStart?, status: TaskStatus, parentUid: String?, rrule: String?,
    ) = TaskEntry(
        id = id,
        listId = listId,
        etag = etag,
        uid = uid,
        title = summary,
        notes = description?.ifEmpty { null },
        due = due?.let { TaskDue(it.value, it.dateOnly, it.tzid) },
        done = status == TaskStatus.COMPLETED || status == TaskStatus.CANCELLED,
        parentUid = parentUid?.ifEmpty { null },
        rrule = rrule?.ifEmpty { null },
    )
}
