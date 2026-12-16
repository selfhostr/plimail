package io.selfhostr.plimail.feature.assistant

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.AiAction
import io.selfhostr.plimail.api.models.AiResultEvent
import io.selfhostr.plimail.api.models.AiRunBody
import io.selfhostr.plimail.api.models.AiRunBodyOptions
import io.selfhostr.plimail.api.models.ProposedTask
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.ZoneId
import javax.inject.Inject

/** The assistant's actions on the message open in the reader (iOS `AIMailSheet`). */
enum class MailAction(val action: AiAction) {
    Summarize(AiAction.SUMMARIZE),
    Reply(AiAction.REPLY),
    Translate(AiAction.TRANSLATE),
    Tasks(AiAction.TASKS),
    Event(AiAction.EVENT),
    Ask(AiAction.ASK),
}

data class MailAssistantState(
    val action: MailAction? = null,
    val question: String = "",
    val text: String = "",
    val running: Boolean = false,
    val failure: AssistantFailure? = null,
    /** "Extraire les tâches": the tasks found, once the answer is in. */
    val tasks: List<ProposedTask> = emptyList(),
    /** "Ajouter à l'agenda": the meeting found, once the answer is in. */
    val event: AiResultEvent? = null,
    /** The answer is in (tasks and event are known). */
    val done: Boolean = false,
) {
    val canAsk: Boolean get() = !running && question.isNotBlank()
}

/** One per message (the sheet keys it by the message id): the answer stays while the sheet is closed and opened again. */
@HiltViewModel
class MailAssistantViewModel @Inject constructor(
    private val repo: AssistantRepository,
    private val stream: AssistantRunStream,
) : ViewModel() {
    private val _state = MutableStateFlow(MailAssistantState())
    val state: StateFlow<MailAssistantState> = _state.asStateFlow()
    private var job: Job? = null

    /** The settings' `translateTo`, asked once: "Traduire" names it, as iOS does. */
    private var translateTo: String? = null

    fun setQuestion(text: String) = _state.update { it.copy(question = text) }

    /** "Poser une question": [messageId] is the message the sheet is about; the server reads it and its thread itself. */
    fun ask(messageId: String) {
        val prompt = _state.value.question.trim()
        if (prompt.isEmpty() || _state.value.running) return
        run(messageId, MailAction.Ask, prompt)
    }

    fun run(messageId: String, action: MailAction) {
        if (!_state.value.running) run(messageId, action, null)
    }

    /** "Recommencer". */
    fun retry(messageId: String) {
        val action = _state.value.action ?: return
        if (_state.value.running) return
        run(messageId, action, if (action == MailAction.Ask) _state.value.question.trim() else null)
    }

    /** "Actions": back to the list of actions; what was running stops. */
    fun back() {
        job?.cancel()
        _state.update { MailAssistantState(question = it.question) }
    }

    private fun run(id: String, action: MailAction, prompt: String?) {
        job?.cancel()
        _state.update { it.copy(action = action, text = "", running = true, failure = null, tasks = emptyList(), event = null, done = false) }
        // The dates of tasks and meetings are read in the phone's time zone, as on iOS.
        val zone = if (action == MailAction.Tasks || action == MailAction.Event) ZoneId.systemDefault().id else null
        job = viewModelScope.launch {
            try {
                // The translation goes to the language of the settings; when they cannot be read, the server picks the same one.
                val language = if (action == MailAction.Translate) language() else null
                val options = if (prompt != null || zone != null || language != null) {
                    AiRunBodyOptions(prompt = prompt, language = language, timeZone = zone)
                } else {
                    null
                }
                var finished = false
                // A streamed answer comes in pieces (or, from some providers, in one): each one shows as it comes.
                stream.run(AiRunBody(action = action.action, messageId = id, options = options)).collect { event ->
                    when (event) {
                        is RunEvent.Delta -> _state.update { it.copy(text = it.text + event.text) }
                        is RunEvent.Result -> {
                            finished = true
                            val result = event.result
                            _state.update { it.copy(text = result.text, running = false, tasks = result.tasks.orEmpty(), event = result.event, done = true) }
                        }
                    }
                }
                if (!finished) _state.update { it.copy(running = false, failure = AssistantFailure.Unreachable) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(running = false, failure = e.toAssistantFailure()) }
            }
        }
    }

    private suspend fun language(): String? = translateTo ?: try {
        repo.settings().translateTo.takeIf { it.isNotBlank() }?.also { translateTo = it }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
}
