package io.selfhostr.plimail.feature.tasks

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException
import javax.inject.Inject

/**
 * The Tâches screen, as the web's and the iOS one. Tasks are read live from CalDAV, so what is shown is what this
 * model last read or wrote; every write goes to the server. « Annuler » is the app's [UndoCenter]: a tick is sent
 * at once and undone by an update, a delete is held back until the toast is gone.
 */
@HiltViewModel
class TasksViewModel @Inject constructor(
    private val repository: TasksRepository,
    private val undo: UndoCenter,
    private val clock: TasksClock,
) : ViewModel() {
    private val own = MutableStateFlow(clock.now().let { TasksUiState(today = it.toLocalDate(), zone = it.zone) })

    val state: StateFlow<TasksUiState> = combine(own, undo.hidden) { s, hidden -> s.copy(hidden = hidden) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, own.value)

    private var loadJob: Job? = null

    init {
        load()
    }

    // ---- Loading ----------------------------------------------------------------------------------------

    /** The lists and the tasks of each. A list that cannot be read is named, the others are shown. */
    fun load() {
        loadJob?.cancel()
        loadJob = viewModelScope.launch {
            own.update { it.copy(refreshing = true, today = clock.now().toLocalDate(), zone = clock.now().zone) }
            try {
                val found = repository.lists()
                val tasks = mutableListOf<TaskEntry>()
                val failed = found.failedAccounts.toMutableList()
                for (list in found.lists) {
                    try {
                        tasks += repository.tasks(list.id)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        // A dead session or a lost network is not one list's fault: say so once, not per list.
                        if (e is IOException || (e is ApiException && e.status == 401)) throw e
                        failed += list.name
                    }
                }
                own.update { it.copy(lists = found.lists, tasks = tasks, failedLists = failed, loaded = true, refreshing = false, error = null) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                own.update {
                    // Showing what was read before beats an empty screen; only a first load fails the whole screen.
                    if (it.lists.isEmpty() && it.tasks.isEmpty()) {
                        it.copy(loaded = true, refreshing = false, error = if (e is IOException) TasksError.Network else TasksError.Load)
                    } else {
                        it.copy(loaded = true, refreshing = false)
                    }
                }
                if (own.value.error == null) inform(errorOf(e))
            }
        }
    }

    fun dismissError() = own.update { it.copy(error = null) }

    fun filter(listId: String?) = own.update { it.copy(filter = listId) }

    fun toggleShowDone() = own.update { it.copy(showDone = !it.showDone) }

    // ---- Ticking ----------------------------------------------------------------------------------------

    /** Ticks a task, or opens it again when it was done. The server decides what a repeating task becomes. */
    fun toggle(task: TaskEntry) {
        val s = own.value
        if (task.id in s.busy || s.isReadOnly(task)) return
        own.update { it.copy(busy = it.busy + task.id) }
        viewModelScope.launch {
            try {
                if (task.done) {
                    replace(repository.update(task, TaskPatch(done = false)))
                } else {
                    val saved = repository.complete(task)
                    replace(saved)
                    undo.offer(ToastText(R.string.tasks_toast_done)) { undo.launchQuietly { reopen(saved, task) } }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                fail(e)
            } finally {
                own.update { it.copy(busy = it.busy - task.id) }
            }
        }
    }

    /** « Annuler » after a tick: opens the task again, and puts back the due date a repeating task moved on. */
    private suspend fun reopen(saved: TaskEntry, before: TaskEntry) {
        val patch = TaskPatch(done = false, due = if (saved.due != before.due && before.due != null) Optional(before.due) else null)
        try {
            replace(repository.update(saved, patch))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            fail(e)
        }
    }

    // ---- Editing ----------------------------------------------------------------------------------------

    fun newTask() {
        val s = own.value
        val list = s.writableLists.firstOrNull { it.id == s.filter } ?: s.writableLists.firstOrNull() ?: return
        own.update { it.copy(editor = TaskEditor(listId = list.id)) }
    }

    fun edit(task: TaskEntry) = own.update {
        it.copy(editor = TaskEditor(task, task.title, task.notes.orEmpty(), task.due?.day(it.zone), task.listId))
    }

    fun updateEditor(change: (TaskEditor) -> TaskEditor) = own.update { s -> s.copy(editor = s.editor?.let(change)) }

    fun closeEditor() = own.update { it.copy(editor = null) }

    /** Creates the task, or sends only what changed. */
    fun save() {
        val editor = own.value.editor ?: return
        if (editor.saving) return
        val title = editor.title.trim()
        val notes = editor.notes.trim()
        if (title.isEmpty() || editor.listId.isEmpty()) return
        val task = editor.task
        if (task != null && own.value.isReadOnly(task)) return
        own.update { it.copy(editor = editor.copy(saving = true, error = null)) }
        viewModelScope.launch {
            try {
                if (task == null) {
                    val saved = repository.create(editor.listId, title, editor.due?.let(TaskDue::day), notes.ifEmpty { null })
                    own.update { it.copy(tasks = it.tasks + saved, editor = null) }
                } else {
                    val patch = TaskPatch(
                        title = title.takeIf { it != task.title },
                        notes = if (notes != task.notes.orEmpty()) Optional(notes.ifEmpty { null }) else null,
                        // The due date is only sent when the day changed: a time of day set elsewhere survives.
                        due = if (editor.due != task.due?.day(own.value.zone)) Optional(editor.due?.let(TaskDue::day)) else null,
                    )
                    if (!patch.isEmpty) replace(repository.update(task, patch))
                    own.update { it.copy(editor = null) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = errorOf(e)
                own.update { s -> s.copy(editor = s.editor?.copy(saving = false, error = error)) }
                if (error == TasksError.Conflict) {
                    own.update { it.copy(editor = null) }
                    load()
                }
            }
        }
    }

    // ---- Deleting ---------------------------------------------------------------------------------------

    /** The task and its subtasks leave the list now; the server hears of it once the toast has gone. */
    fun delete(task: TaskEntry) {
        val s = own.value
        if (s.isReadOnly(task)) return
        val doomed = listOf(task) + s.tasks.filter { it.listId == task.listId && it.parentUid == task.uid }
        own.update { it.copy(editor = null) }
        undo.hold(ToastText(R.string.tasks_toast_deleted), doomed.map { it.id }) { commitDelete(doomed) }
    }

    private suspend fun commitDelete(doomed: List<TaskEntry>) {
        var failure: Exception? = null
        for (task in doomed) {
            try {
                repository.delete(task)
                own.update { s -> s.copy(tasks = s.tasks.filter { it.id != task.id }) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failure = e
            }
        }
        failure?.let { fail(it) }
    }

    // ---- Errors -----------------------------------------------------------------------------------------

    private fun replace(task: TaskEntry) = own.update { s -> s.copy(tasks = s.tasks.map { if (it.id == task.id) task else it }) }

    private fun errorOf(e: Exception): TasksError = when {
        e is IOException -> TasksError.Network
        e !is ApiException -> TasksError.Save
        e.status == 409 -> TasksError.Conflict
        e.status == 403 -> TasksError.ReadOnly
        else -> TasksError.Save
    }

    private fun inform(error: TasksError) {
        undo.inform(ToastText(errorText(error)))
    }

    /** A write failed: say why, and read again when the task changed on the server. */
    private fun fail(e: Exception) {
        val error = errorOf(e)
        inform(error)
        if (error == TasksError.Conflict) load()
    }
}

/** Today, injected so a test can pin it. */
fun interface TasksClock {
    fun now(): java.time.ZonedDateTime
}

internal fun errorText(error: TasksError): Int = when (error) {
    TasksError.Load -> R.string.tasks_error_load
    TasksError.Network -> R.string.tasks_error_network
    TasksError.Save -> R.string.tasks_error_save
    TasksError.ReadOnly -> R.string.tasks_error_read_only
    TasksError.Conflict -> R.string.tasks_error_conflict
}

