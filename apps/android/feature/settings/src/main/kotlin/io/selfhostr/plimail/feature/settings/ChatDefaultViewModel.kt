package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.PreferencesJsonApi
import io.selfhostr.plimail.core.network.NotificationPlaces
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import javax.inject.Inject

data class ChatDefaultUiState(
    /** The person is in an organisation: without one the whole Messagerie part is left out. */
    val member: Boolean = false,
    /** `chatNotifications` as the server holds it; null until it has been read (the switches stay disabled). */
    val choice: String? = null,
    /** The preferences hold a default: a sign that the server has it (the accounts' places are the other). */
    val hasKey: Boolean = false,
    val conversations: List<PlacesConversation> = emptyList(),
    val showAll: Boolean = false,
    /** The conversations changed here stay in sight whatever they become. */
    val touched: Set<String> = emptySet(),
    val error: SettingsError? = null,
)

interface ChatDefaultActions {
    fun setPlace(place: NotifyPlace, on: Boolean) {}
    fun setConversationPlace(id: String, place: NotifyPlace, on: Boolean) {}
    fun toggleAll() {}
}

/**
 * Notifications › Messagerie: the default (`chatNotifications` of the preferences, shared with the web) and the
 * conversations that differ from it (specs/api/chat.md, Mute and hide). Every write waits for the ones before it, reads
 * what the server holds, and changes only its own half; an answer older than a tap never undoes it.
 */
@HiltViewModel
class ChatDefaultViewModel @Inject constructor(
    private val api: AuthApi,
    private val json: PreferencesJsonApi,
    private val chat: ChatPlacesApi,
) : ViewModel(), ChatDefaultActions {
    private val _state = MutableStateFlow(ChatDefaultUiState())
    val state: StateFlow<ChatDefaultUiState> = _state.asStateFlow()
    private val writes = Mutex()
    private var pending = 0

    init {
        viewModelScope.launch {
            // Outside an organisation, or on a server without chat, there is nothing to show.
            val member = runCatching { inOrganisation(chat.me()) }.getOrDefault(false)
            if (!member) return@launch
            attempt(SettingsError.Load) { json.get() }
                .onSuccess { p -> _state.update { if (pending > 0) it.copy(member = true) else it.copy(member = true, choice = usualOf(p) ?: NotificationPlaces.ALL, hasKey = usualOf(p) != null) } }
                .onFailure { e -> _state.update { it.copy(member = true, error = e.settingsError) } }
            reloadConversations()
        }
    }

    private suspend fun reloadConversations() {
        val list = runCatching { parseConversations(chat.conversations()) }.getOrNull() ?: return
        _state.update { if (pending > 0) it else it.copy(conversations = list) }
    }

    override fun toggleAll() = _state.update { it.copy(showAll = !it.showAll) }

    /** What the server holds for the default now: absent means `all` (auth.md, patchPreferences). */
    private suspend fun readUsual(): String = usualOf(json.get()) ?: NotificationPlaces.ALL

    override fun setPlace(place: NotifyPlace, on: Boolean) {
        val before = _state.value.choice ?: return
        val shown = place.apply(before, on)
        _state.update { s ->
            // The conversations that follow it change with it, and what they count.
            s.copy(choice = shown, error = null, conversations = s.conversations.map { if (it.choice == before) it.copy(choice = shown) else it })
        }
        pending++
        viewModelScope.launch {
            try {
                writes.withLock {
                    var held = before
                    attempt(SettingsError.Save) {
                        held = readUsual()
                        api.authPatchPreferences(mapOf("chatNotifications" to JsonPrimitive(place.apply(held, on)))).bodyOrThrow()
                    }.onFailure { e -> _state.update { it.copy(error = e.settingsError) } }
                    if (pending == 1) {
                        // The last write: what the server holds is what shows, a refusal included.
                        runCatching { readUsual() }.onSuccess { held = it }
                        _state.update { it.copy(choice = held) }
                    }
                }
            } finally {
                pending--
            }
            if (pending == 0) reloadConversations()
        }
    }

    override fun setConversationPlace(id: String, place: NotifyPlace, on: Boolean) {
        val shown = _state.value.conversations.firstOrNull { it.id == id } ?: return
        val before = shown.choice
        setConversation(id, place.apply(before, on))
        _state.update { it.copy(touched = it.touched + id, error = null) }
        pending++
        viewModelScope.launch {
            try {
                writes.withLock {
                    var held = before
                    attempt(SettingsError.Save) {
                        held = parseConversations(chat.conversations()).firstOrNull { it.id == id }?.choice ?: held
                        chat.setSettings(id, JsonObject(mapOf("notifications" to JsonPrimitive(place.apply(held, on)))))
                    }.onFailure { e ->
                        if (pending == 1) setConversation(id, held)
                        _state.update { it.copy(error = e.settingsError) }
                    }
                }
            } finally {
                pending--
            }
            if (pending == 0) reloadConversations()
        }
    }

    private fun setConversation(id: String, choice: String) = _state.update { s ->
        s.copy(conversations = s.conversations.map { if (it.id == id) it.copy(choice = choice) else it })
    }
}
