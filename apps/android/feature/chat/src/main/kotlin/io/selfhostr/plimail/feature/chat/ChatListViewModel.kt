package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.feature.rooms.ChatLive
import io.selfhostr.plimail.feature.rooms.LiveEvent
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A conversation of the list with its last message, when the server sent one; [bot]: the bot channel, under the name of one of its bots. */
data class ConversationRow(val conversation: ChatConversation, val preview: String? = null, val bot: ChatBot? = null) {
    val key: String get() = bot?.let { "bot:" + it.id } ?: conversation.id
}

internal data class ChatListUiState(
    val loading: Boolean = true,
    /** A pull on the list: true until the reload ends. */
    val refreshing: Boolean = false,
    val org: ChatOrg? = null,
    /** The user is in no organisation: the screen says how to get into one. */
    val noOrg: Boolean = false,
    val rows: List<ConversationRow> = emptyList(),
    /** Unread messages over every conversation, as the server counts them (the tab's badge). */
    val unreadTotal: Int = 0,
    /** The user's own order of the teams (`chatOrder` of the preferences); empty when never set or unreadable. */
    val order: ChatOrder = ChatOrder(),
    /** The default of the whole chat when the server has it; the menus mark it. */
    val usual: String? = null,
    /** Everyone of the organisation the user may write to (`chat.members`), for « Personnes »; empty when it could not be read. */
    val members: List<ChatMember> = emptyList(),
    val myId: String = "",
    /** The person whose conversation is being opened, and the conversation once it is there (the screen opens it). */
    val opening: String? = null,
    val opened: ChatConversation? = null,
    val presence: Map<String, ChatStatus> = emptyMap(),
    val photos: Map<String, String> = emptyMap(),
    val error: ChatError? = null,
    /** A failed change of a conversation's settings: said over the list, which stays. */
    val notice: ChatError? = null,
    /** `chat.me` says `features.rooms`: the list shows the voice rooms section. */
    val roomsEnabled: Boolean = false,
    /** `chat.me` says `createChannels: false` (an external user): no group and no voice room is offered. */
    val canCreateChannels: Boolean = true,
    /** `chat.me` says `features.conversationActions`: mark unread, leave and delete a direct message are offered. */
    val conversationActions: Boolean = false,
    /** An administrator of the organisation: manages every channel. */
    val admin: Boolean = false,
    /** The bots of the organisation; empty when there is none or they could not be read. */
    val bots: List<ChatBot> = emptyList(),
) {
    val sections: ChatSections get() = ChatSections.of(rows, order)
    val teams: List<ConversationRow> get() = sections.teams
    val directs: List<ConversationRow> get() = sections.directs
    val hidden: List<ConversationRow> get() = sections.hidden
    val botRows: List<ConversationRow> get() = botRows(sections.bots, bots)
    val unread: Int get() = badgeCount(rows.map { it.conversation })
    /** The lines of « Personnes »: the conversations with a person, then the members who have none. */
    val people: List<PersonEntry> get() = sections.let { peopleEntries(it.directs, it.hidden.filter { r -> !r.conversation.isTeam }, members, myId) }
    val empty: Boolean get() = !loading && error == null && !noOrg && rows.isEmpty() && members.none { it.id != myId }
}

/**
 * The list of conversations. The server sends each one's last message and the unread total, so one read of
 * `chat.conversations` fills the list, the peers of the direct messages bringing their photo and status. The user's own profile is
 * [MyProfileViewModel]'s.
 */
@HiltViewModel
internal class ChatListViewModel @Inject constructor(
    private val repository: ChatRepository,
    private val strings: ChatStrings,
    val media: ChatMedia,
    private val live: ChatLive = NoChatLive,
) : ViewModel() {
    private val _state = MutableStateFlow(ChatListUiState())
    val state: StateFlow<ChatListUiState> = _state.asStateFlow()
    private var load: Job? = null

    init {
        viewModelScope.launch {
            repository.gone.collect { id ->
                _state.update { st -> st.copy(rows = st.rows.filterNot { it.conversation.id == id }).let { it.copy(unreadTotal = it.unread) } }
            }
        }
    }

    /** The socket holds: [follow] keeps the list current, the poll rests. */
    val connected: StateFlow<Boolean> get() = live.connected

    /**
     * Follows the socket while the list is in front (the screen calls it then, and cancels it): each change reads the list
     * again, a message only what it moves (the conversations and the count). However much is said, that is fewer requests
     * than the poll made: one such read in [LIGHT_GAP_MS], one of everything (the members, the preferences) in [FULL_GAP_MS].
     */
    suspend fun follow() = coroutineScope {
        val wake = Channel<Unit>(Channel.CONFLATED)
        var everything = false
        launch {
            live.events().collect { event ->
                when (event) {
                    is LiveEvent.Presence -> return@collect note(event)
                    LiveEvent.Reconnected -> everything = true
                    is LiveEvent.Changed -> everything = everything || event.people
                    is LiveEvent.Posted, is LiveEvent.Edited -> Unit
                    is LiveEvent.Typing, is LiveEvent.Quote, is LiveEvent.Reaction -> return@collect
                }
                wake.trySend(Unit)
            }
        }
        var rest: Job? = null
        for (ask in wake) {
            load?.join()
            val all = everything && rest?.isActive != true
            if (all) {
                everything = false
                rest = launch {
                    delay(FULL_GAP_MS)
                    if (everything) wake.trySend(Unit)
                }
            }
            reload(refreshing = false, light = !all)
            load?.join()
            delay(LIGHT_GAP_MS)
        }
    }

    private fun note(event: LiveEvent.Presence) {
        val status = ChatStatus.of(event.status) ?: return
        _state.update { s ->
            // What a row draws comes from the member or from this map: both follow.
            s.copy(
                presence = s.presence + (event.userId to status),
                members = s.members.map { if (it.id == event.userId) it.copy(status = event.status) else it },
                rows = s.rows.map { r -> r.conversation.peer?.takeIf { it.id == event.userId }?.let { r.copy(conversation = r.conversation.copy(peer = it.copy(status = event.status))) } ?: r },
            )
        }
    }

    /** The first load, a return to the screen, a tick of the poll: no spinner, the rows stay while it runs. */
    fun sync() = reload(refreshing = false)

    /** The pull on the list. */
    fun refresh() = reload(refreshing = true)

    fun retry() = reload(refreshing = false)

    /** [light]: only the conversations and the count, the rest stays as it was read. */
    private fun reload(refreshing: Boolean, light: Boolean = false) {
        load?.cancel()
        load = viewModelScope.launch {
            if (refreshing) _state.update { it.copy(refreshing = true) }
            try {
                val seat = repository.me()
                if (seat.org == null) {
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, rows = emptyList(), roomsEnabled = false, error = null) }
                    return@launch
                }
                // The direct messages carry their peer's photo and status: one read fills the list.
                val conversations = repository.conversations()
                val preferences = if (light) null else repository.listPreferences()
                val members = if (light) null else repository.membersOrNull()
                val bots = if (light || conversations.none { it.bots }) null else repository.bots()?.bots
                // A list read before a tap was written is older than the screen: it waits for the tap's own read.
                if (repository.settingsPending.get() > 0) {
                    _state.update { it.copy(loading = false, refreshing = false) }
                    return@launch
                }
                _state.update {
                    // The members bring theirs too: « Personnes » lists the ones without a conversation.
                    val directory = ChatDirectory.of((members ?: it.members) + conversations.mapNotNull { c -> c.peer })
                    it.copy(
                        loading = false,
                        refreshing = false,
                        noOrg = false,
                        org = seat.org,
                        unreadTotal = seat.unreadTotal,
                        order = preferences?.order ?: it.order,
                        usual = preferences?.usual ?: it.usual,
                        members = members ?: it.members,
                        myId = seat.userId,
                        roomsEnabled = seat.features.rooms,
                        canCreateChannels = seat.createChannels,
                        conversationActions = seat.features.conversationActions,
                        admin = seat.isAdmin,
                        bots = bots ?: it.bots,
                        error = null,
                        rows = conversations.map { c -> ConversationRow(c, previewFor(c, seat.userId)) },
                        presence = directory.presence,
                        photos = directory.photos,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e.isChatGone()) {
                    _state.update { it.copy(loading = false, refreshing = false, noOrg = true, org = null, rows = emptyList(), roomsEnabled = false, error = null) }
                } else {
                    // Rows already shown stay: a failed tick of the poll must not blank the list.
                    _state.update {
                        it.copy(loading = false, refreshing = false, error = if (it.rows.isEmpty()) e.toChatError(ChatError.Load) else null)
                    }
                }
            }
        }
    }

    /**
     * The conversation's notifications and/or hidden choice, shown at once and sent; the list is read again after, to
     * take the server's answer (or to go back to what it holds if it refused).
     */
    fun setSettings(conversation: ChatConversation, notifications: String? = null, hidden: Boolean? = null) {
        val before = _state.value.rows.firstOrNull { it.conversation.id == conversation.id }?.conversation ?: conversation
        _state.update { st ->
            st.copy(
                rows = st.rows.map { if (it.conversation.id == conversation.id) it.copy(conversation = it.conversation.withSettings(notifications, hidden)) else it },
            ).let { it.copy(unreadTotal = it.unread) }
        }
        viewModelScope.launch {
            try {
                repository.setSettings(conversation.id, notifications, hidden)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Refused, the server out of reach too: the choice and what it counted come back at once.
                _state.update { st ->
                    st.copy(
                        notice = ChatError.Settings,
                        rows = st.rows.map { if (it.conversation.id == conversation.id) it.copy(conversation = it.conversation.restoringChoices(before)) else it },
                    ).let { it.copy(unreadTotal = it.unread) }
                }
            }
            // Another tap still being written: its own end reads the list.
            if (repository.settingsPending.get() == 0) reload(refreshing = false)
        }
    }

    /** « Marquer comme lu »: the count goes at once and the mark is sent; refused, it comes back with a notice. */
    fun markRead(conversation: ChatConversation) = mark(conversation, { it.read() }) { repository.markReadFromList(conversation) }

    /** « Marquer comme non lu »: shown at once, as « lu ». The conversation is not open here, so nothing reads it back. */
    fun markUnread(conversation: ChatConversation) = mark(conversation, { it.unreadAgain() }) { repository.markUnread(conversation.id) }

    private fun mark(conversation: ChatConversation, shown: (ChatConversation) -> ChatConversation, call: suspend () -> Unit) {
        fun show(change: (ChatConversation) -> ChatConversation) = _state.update { st ->
            st.copy(rows = st.rows.map { if (it.conversation.id == conversation.id) it.copy(conversation = change(it.conversation)) else it })
                .let { it.copy(unreadTotal = it.unread) }
        }
        show(shown)
        viewModelScope.launch {
            try {
                call()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                show { conversation }
                _state.update { it.copy(notice = e.toChatError(ChatError.Settings)) }
            }
            if (repository.settingsPending.get() == 0) reload(refreshing = false)
        }
    }

    /** Leave or delete, once confirmed: the row goes when the server has done it ([ChatRepository.gone]). */
    fun end(conversation: ChatConversation, end: ConversationEnd) {
        viewModelScope.launch {
            try {
                when (end) {
                    ConversationEnd.Leave -> repository.leaveTeam(conversation.id)
                    ConversationEnd.Delete -> repository.deleteTeam(conversation.id)
                    ConversationEnd.DeleteDirect -> repository.deleteDirect(conversation.id)
                }
                // A read asked before would bring the row back.
                reload(refreshing = false)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(notice = e.toChatError(end.failure)) }
            }
        }
    }

    /** A tap on a member who has no conversation yet: it is made now, as the web does, and opened. */
    fun openPerson(member: ChatMember) {
        if (_state.value.opening != null) return
        _state.update { it.copy(opening = member.id) }
        viewModelScope.launch {
            try {
                val conversation = repository.openDirect(member.id)
                _state.update { it.copy(opening = null, opened = conversation) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(opening = null, notice = e.toChatError(ChatError.Load)) }
            }
        }
    }

    /** A row was tapped: the dot of a new channel goes at once; the thread tells the server, and the next read says what it holds. */
    fun opening(conversationId: String) = _state.update { s ->
        s.copy(rows = s.rows.map { if (it.conversation.id == conversationId && it.conversation.isNew) it.copy(conversation = it.conversation.copy(isNew = false)) else it })
    }

    fun openedHandled() = _state.update { it.copy(opened = null) }

    fun noticeShown() = _state.update { it.copy(notice = null) }

    private fun previewFor(c: ChatConversation, myId: String): String? =
        c.lastMessage?.let { previewOf(it, myId, withAuthor = c.isTeam, you = strings.you) }

    internal companion object {
        const val POLL_MS = 15_000L
        const val LIGHT_GAP_MS = 7_500L
        const val FULL_GAP_MS = 60_000L
    }
}
