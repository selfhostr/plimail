package io.selfhostr.plimail.feature.assistant

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.models.AiChatBody
import io.selfhostr.plimail.api.models.AiChatContext
import io.selfhostr.plimail.api.models.AiChatMessage
import io.selfhostr.plimail.api.models.AiChatRole
import io.selfhostr.plimail.api.models.AiConversationSummary
import io.selfhostr.plimail.api.models.AiFoundMessage
import io.selfhostr.plimail.api.models.AiRead
import io.selfhostr.plimail.api.models.AiStoredMessage
import io.selfhostr.plimail.core.network.ApiException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import javax.inject.Inject

/** What the assistant wanted to look up in other mails and may not without the person (`event: ask`): [inbox] is `unread` or `waiting`. */
data class OtherMailsAsk(val searches: List<String>, val inbox: String?)

/**
 * One message of the conversation; the searches, the mails read and the mails found belong to the answer they led to.
 * [reads]: the mails the assistant read by itself for it, once each (« Lu : objet »). [asks]: what it was not allowed to
 * look up, for the person to allow; not kept with the conversation.
 */
data class ChatTurn(
    val fromUser: Boolean,
    val text: String,
    val searches: List<String> = emptyList(),
    val found: List<AiFoundMessage> = emptyList(),
    val reads: List<AiFoundMessage> = emptyList(),
    val asks: OtherMailsAsk? = null,
)

/** The saved conversations: [items] null while they load. */
data class HistoryState(
    val items: List<AiConversationSummary>? = null,
    val failed: Boolean = false,
    val openFailed: Boolean = false,
    val confirmDeleteAll: Boolean = false,
)

data class AssistantUiState(
    val turns: List<ChatTurn> = emptyList(),
    val draft: String = "",
    /** "Chercher dans mes mails": the model may search the user's mail. On by default, as on iOS. */
    val searching: Boolean = true,
    val running: Boolean = false,
    val failure: AssistantFailure? = null,
    /** The saved conversation this one is, once its first answer is saved. */
    val conversationId: String? = null,
    /** Not null: the history replaces the conversation. */
    val history: HistoryState? = null,
) {
    val canSend: Boolean get() = !running && draft.isNotBlank()
}

@HiltViewModel
class AssistantViewModel @Inject constructor(
    private val repo: AssistantRepository,
    private val stream: AssistantStream,
) : ViewModel() {
    private val _state = MutableStateFlow(AssistantUiState())
    val state: StateFlow<AssistantUiState> = _state.asStateFlow()

    private var job: Job? = null
    private val saves = Mutex()

    /** Bumped when the conversation is replaced (new, opened, deleted): a save under way must not claim the new one. */
    private var generation = 0

    fun setDraft(text: String) = _state.update { it.copy(draft = text) }

    fun setSearching(on: Boolean) = _state.update { it.copy(searching = on) }

    fun send() {
        val s = _state.value
        val text = s.draft.trim()
        if (text.isEmpty() || s.running) return
        ask(s.turns + ChatTurn(fromUser = true, text = text), otherMails = false)
    }

    /** « Chercher dans mes mails » under an answer that could not: the last question goes again, other mails allowed for it alone. */
    fun allowOtherMails() {
        val s = _state.value
        val at = s.turns.indexOfLast { it.fromUser }
        if (at < 0 || s.running) return
        ask(s.turns.take(at + 1), otherMails = true)
    }

    private fun ask(turns: List<ChatTurn>, otherMails: Boolean) {
        val s = _state.value
        val body = AiChatBody(
            messages = turns.filter { it.text.isNotBlank() }.takeLast(MAX_MESSAGES).map {
                AiChatMessage(if (it.fromUser) AiChatRole.USER else AiChatRole.ASSISTANT, it.text.take(MAX_CONTENT))
            },
            context = AiChatContext(draft = null, replyTo = null, message = null, search = s.searching, otherMails = otherMails.takeIf { it }),
        )
        _state.update { it.copy(turns = turns + ChatTurn(fromUser = false, text = ""), draft = "", running = true, failure = null) }
        val mine = generation
        job = viewModelScope.launch {
            try {
                stream.chat(body).collect { event ->
                    when (event) {
                        is ChatEvent.Delta -> updateAnswer { it.copy(text = it.text + event.text) }
                        is ChatEvent.Search -> updateAnswer { it.copy(searches = it.searches + event.query) }
                        // Once for each mail, whatever the number of times the model opened it.
                        is ChatEvent.Read -> event.read.message?.let { mail ->
                            updateAnswer { if (it.reads.any { r -> r.id == mail.id }) it else it.copy(reads = (it.reads + mail).take(MAX_READS)) }
                        }
                        is ChatEvent.Found -> updateAnswer { it.copy(found = event.messages) }
                        is ChatEvent.Ask -> updateAnswer { it.copy(asks = OtherMailsAsk(event.searches, event.inbox)) }
                    }
                }
            } catch (e: CancellationException) {
                // Stopped: what came is kept.
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(failure = e.toAssistantFailure()) }
            } finally {
                if (mine == generation) settle()
            }
        }
    }

    /** "Arrêter": the answer so far stays and is saved. */
    fun stop() {
        job?.cancel()
    }

    private fun updateAnswer(change: (ChatTurn) -> ChatTurn) = _state.update { st ->
        val last = st.turns.lastOrNull()?.takeIf { !it.fromUser } ?: return@update st
        st.copy(turns = st.turns.dropLast(1) + change(last))
    }

    /** The run is over: an answer that said nothing goes, the conversation is saved. */
    private fun settle() {
        var settled = emptyList<ChatTurn>()
        _state.update { st ->
            val kept = st.turns.lastOrNull()?.takeIf { !it.fromUser && it.text.isEmpty() && it.found.isEmpty() && it.asks == null }
                ?.let { st.turns.dropLast(1) } ?: st.turns
            settled = kept
            st.copy(turns = kept, running = false)
        }
        save(settled)
    }

    /** One save at a time: the first creates the conversation, the next ones replace its messages. A failed save never breaks the chat. */
    private fun save(turns: List<ChatTurn>) {
        if (turns.isEmpty()) return
        val gen = generation
        val messages = turns.map { it.stored() }
        viewModelScope.launch {
            saves.withLock {
                if (gen != generation) return@withLock
                try {
                    var id = _state.value.conversationId
                    if (id != null) {
                        try {
                            repo.update(id, messages)
                        } catch (e: ApiException) {
                            // Deleted meanwhile (another device): saved again as a new one.
                            if (e.status != 404) throw e
                            id = null
                        }
                    }
                    if (id == null) {
                        val created = repo.create(messages)
                        if (gen == generation) _state.update { it.copy(conversationId = created.id) }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // The history is a convenience.
                }
            }
        }
    }

    /** "Nouvelle conversation". */
    fun newConversation() {
        reset()
        _state.update { it.copy(history = null) }
    }

    private fun reset() {
        generation++
        job?.cancel()
        _state.update { it.copy(turns = emptyList(), draft = "", running = false, failure = null, conversationId = null) }
    }

    fun openHistory() {
        _state.update { it.copy(history = HistoryState()) }
        loadHistory()
    }

    fun closeHistory() = _state.update { it.copy(history = null) }

    fun loadHistory() {
        _state.update { st -> st.copy(history = st.history?.copy(items = null, failed = false)) }
        viewModelScope.launch {
            try {
                val items = repo.conversations()
                _state.update { st -> st.copy(history = st.history?.copy(items = items)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { st -> st.copy(history = st.history?.copy(failed = true)) }
            }
        }
    }

    /** Opens a saved conversation: it goes on from there. */
    fun open(id: String) {
        viewModelScope.launch {
            try {
                val c = repo.conversation(id)
                generation++
                job?.cancel()
                _state.update {
                    it.copy(
                        turns = c.messages.map { m ->
                            ChatTurn(m.role == AiChatRole.USER, m.content, m.searches.orEmpty(), m.found.orEmpty(), reads = m.reads.orEmpty().mapNotNull(AiRead::message))
                        },
                        draft = "", running = false, failure = null, conversationId = c.id, history = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { st -> st.copy(history = st.history?.copy(openFailed = true)) }
            }
        }
    }

    fun delete(id: String) {
        viewModelScope.launch {
            try {
                repo.delete(id)
                if (_state.value.conversationId == id) reset()
                _state.update { st -> st.copy(history = st.history?.copy(items = st.history.items?.filter { it.id != id }, openFailed = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { st -> st.copy(history = st.history?.copy(failed = true)) }
            }
        }
    }

    fun askDeleteAll(ask: Boolean) = _state.update { st -> st.copy(history = st.history?.copy(confirmDeleteAll = ask)) }

    fun deleteAll() {
        viewModelScope.launch {
            try {
                repo.deleteAll()
                reset()
                _state.update { st -> st.copy(history = st.history?.copy(items = emptyList(), confirmDeleteAll = false, failed = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { st -> st.copy(history = st.history?.copy(failed = true, confirmDeleteAll = false)) }
            }
        }
    }

    private fun ChatTurn.stored() = AiStoredMessage(
        role = if (fromUser) AiChatRole.USER else AiChatRole.ASSISTANT,
        content = text.take(MAX_CONTENT),
        searches = searches.takeIf { it.isNotEmpty() }?.take(MAX_SEARCHES)?.map { it.take(MAX_SEARCH_LENGTH) },
        found = found.takeIf { it.isNotEmpty() }?.take(MAX_FOUND),
        reads = reads.takeIf { it.isNotEmpty() }?.take(MAX_READS)?.map { AiRead(message = it) },
    )

    private companion object {
        const val MAX_MESSAGES = 30
        const val MAX_CONTENT = 20_000
        const val MAX_SEARCHES = 4
        const val MAX_SEARCH_LENGTH = 1_000
        const val MAX_FOUND = 20

        /** The mails an answer shows as read, and the most a conversation keeps of them (`AI_ASSISTANT_MAX_READS` and the rest of the looks). */
        const val MAX_READS = 12
    }
}
