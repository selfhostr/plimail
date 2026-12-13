package io.selfhostr.plimail.feature.tasks

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** A task list of one of the user's CalDAV accounts. [color] is `#rrggbb` when the server keeps one. */
data class TaskList(val id: String, val name: String, val color: String?, val accountName: String, val readOnly: Boolean)

/** A due date as the API writes it: `YYYY-MM-DD` when [dateOnly], else `YYYY-MM-DDTHH:MM:SS`, with `Z` or a [tzid]. */
data class TaskDue(val value: String, val dateOnly: Boolean, val tzid: String? = null) {
    /** The day it falls on, in [zone] for an instant. */
    fun day(zone: ZoneId): LocalDate? = moment(zone)?.toLocalDate()

    /** The moment it falls at; a date alone is the start of its day. */
    fun moment(zone: ZoneId): ZonedDateTime? = runCatching {
        when {
            dateOnly -> LocalDate.parse(value.take(10)).atStartOfDay(zone)
            value.endsWith("Z") -> Instant.parse(value).atZone(zone)
            else -> LocalDateTime.parse(value).atZone(tzid?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: zone).withZoneSameInstant(zone)
        }
    }.getOrNull()

    companion object {
        /** The whole [day]. */
        fun day(day: LocalDate) = TaskDue(day.toString(), dateOnly = true)
    }
}

/** A task with everything the screen edits. */
data class TaskEntry(
    val id: String,
    val listId: String,
    val etag: String?,
    val uid: String,
    val title: String,
    val notes: String?,
    val due: TaskDue?,
    val done: Boolean,
    val parentUid: String?,
    val rrule: String?,
)

/** What to change on a task. A field left out keeps its value; [notes] and [due] hold a nullable to clear. */
data class TaskPatch(
    val title: String? = null,
    val notes: Optional<String?>? = null,
    val due: Optional<TaskDue?>? = null,
    val done: Boolean? = null,
) {
    val isEmpty get() = title == null && notes == null && due == null && done == null
}

/** Says "set to this value, which may be null": a nullable inside a nullable would lose the difference. */
data class Optional<out T>(val value: T)

/** What the screen can tell the user. */
enum class TasksError { Load, Network, Save, ReadOnly, Conflict }

/** The editor of a task: [task] null for a new one. */
data class TaskEditor(
    val task: TaskEntry? = null,
    val title: String = "",
    val notes: String = "",
    val due: LocalDate? = null,
    val listId: String = "",
    val saving: Boolean = false,
    val error: TasksError? = null,
) {
    val isNew get() = task == null
}

data class TasksUiState(
    val lists: List<TaskList> = emptyList(),
    val tasks: List<TaskEntry> = emptyList(),
    /** The lists that could not be read, by name: the others are shown, and the screen says so. */
    val failedLists: List<String> = emptyList(),
    val loaded: Boolean = false,
    val refreshing: Boolean = false,
    val error: TasksError? = null,
    /** The list shown, null for all of them. */
    val filter: String? = null,
    val showDone: Boolean = false,
    /** Deleted tasks that "Annuler" can still bring back. */
    val hidden: Set<String> = emptySet(),
    val busy: Set<String> = emptySet(),
    val editor: TaskEditor? = null,
    val today: LocalDate = LocalDate.now(),
    val zone: ZoneId = ZoneId.systemDefault(),
) {
    val writableLists get() = lists.filter { !it.readOnly }
    fun list(id: String) = lists.firstOrNull { it.id == id }
    fun isReadOnly(task: TaskEntry) = list(task.listId)?.readOnly ?: false

    /** What the list shows, in order: open before done, then by due date, then by title; subtasks under their parent. */
    val rows: List<TaskRow>
        get() {
            val visible = tasks.filter { (filter == null || it.listId == filter) && (showDone || !it.done) && it.id !in hidden }
            val uids = visible.map { it.uid }.toSet()
            val order = Comparator<TaskEntry> { a, b ->
                if (a.done != b.done) return@Comparator if (a.done) 1 else -1
                val x = a.due?.moment(zone)
                val y = b.due?.moment(zone)
                when {
                    x != null && y != null && x != y -> x.compareTo(y)
                    x != null && y == null -> -1
                    x == null && y != null -> 1
                    else -> a.title.compareTo(b.title, ignoreCase = true)
                }
            }
            val children = visible.filter { it.parentUid != null && it.parentUid in uids }.groupBy { it.parentUid }
            val childIds = children.values.flatten().map { it.id }.toSet()
            return visible.filter { it.id !in childIds }.sortedWith(order).flatMap { task ->
                listOf(TaskRow(task, indented = false)) + children[task.uid].orEmpty().sortedWith(order).map { TaskRow(it, indented = true) }
            }
        }
}

data class TaskRow(val task: TaskEntry, val indented: Boolean)

/** A due date as the row shows it. */
enum class DueDay { Today, Tomorrow, Other }

/** The day of [due] relative to [today], and whether it is late (a date alone is late from the next day). */
fun dueLate(due: TaskDue, today: LocalDate, now: ZonedDateTime): Boolean {
    val moment = due.moment(now.zone) ?: return false
    return if (due.dateOnly) moment.toLocalDate().isBefore(today) else moment.isBefore(now)
}

fun dueDay(day: LocalDate, today: LocalDate) = when (day) {
    today -> DueDay.Today
    today.plusDays(1) -> DueDay.Tomorrow
    else -> DueDay.Other
}
