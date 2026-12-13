package io.selfhostr.plimail.feature.assistant

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.AiAction
import io.selfhostr.plimail.api.models.AiRunBody
import io.selfhostr.plimail.api.models.AiRunBodyOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The assistant's actions on the message open in the reader. */
enum class MailAction(val action: AiAction) {
    Summarize(AiAction.SUMMARIZE),
    Reply(AiAction.REPLY),
    Translate(AiAction.TRANSLATE),
    Ask(AiAction.ASK),
}

data class MailAssistantState(
    val action: MailAction? = null,
    val question: String = "",
    val text: String = "",
    val running: Boolean = false,
    val failure: AssistantFailure? = null,
) {
    val canAsk: Boolean get() = !running && question.isNotBlank()
}

/** One per message (the sheet keys it by the message id): the answer stays while the sheet is closed and opened again. */
@HiltViewModel
class MailAssistantViewModel @Inject constructor(private val repo: AssistantRepository) : ViewModel() {
    private val _state = MutableStateFlow(MailAssistantState())
    val state: StateFlow<MailAssistantState> = _state.asStateFlow()
    private var job: Job? = null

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

    private fun run(id: String, action: MailAction, prompt: String?) {
        job?.cancel()
        _state.update { it.copy(action = action, text = "", running = true, failure = null) }
        job = viewModelScope.launch {
            try {
                val result = repo.run(
                    AiRunBody(
                        action = action.action,
                        messageId = id,
                        // The translation goes to the language of the settings (`translateTo`), which the server uses when none is given.
                        options = prompt?.let { AiRunBodyOptions(prompt = it) },
                    ),
                )
                _state.update { it.copy(text = result.text, running = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(running = false, failure = e.toAssistantFailure()) }
            }
        }
    }
}
