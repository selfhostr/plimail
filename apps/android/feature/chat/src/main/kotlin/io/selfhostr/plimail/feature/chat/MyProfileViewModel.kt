package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthUpdateProfileRequest
import io.selfhostr.plimail.core.designsystem.DECORATION_IDS
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import javax.inject.Inject

/**
 * The user's own chat profile: the status they chose ([chosen], null for automatic) and the one the others see
 * ([effective]), whether their calendar's events mean do-not-disturb, and their photo, which shows in the chat only.
 */
data class MyChat(
    val userId: String? = null,
    val chosen: ChatStatus? = null,
    val effective: ChatStatus? = null,
    val calendarDnd: Boolean = true,
    val photo: String? = null,
    /** The decoration worn around the photo (specs/api/chat-decorations.md); null: none. */
    val decoration: String? = null,
    /** A change is on its way to the server. */
    val busy: Boolean = false,
    val error: ChatError? = null,
)

/**
 * What the decoration picker shows (specs/api/chat-decorations.md): [available] are the ones the server has, [members]
 * and [taken] tell which are worn by others. The state is null (no entry in Profil) when the server offers none.
 */
data class DecorationsUi(
    val version: String,
    val available: List<String>,
    val members: List<ChatMember> = emptyList(),
    val taken: Set<String> = emptySet(),
    /** A choice is on its way to the server. */
    val busy: Boolean = false,
    val notice: DecorationNotice? = null,
)

/**
 * The Profil screen and the profile button of the three tabs. [name] is the display name when there is one, else the
 * username; [chatOn] is false for a user in no organisation, who has no chat photo and no status to set.
 */
data class MyProfileState(
    val loaded: Boolean = false,
    val username: String = "",
    val displayName: String? = null,
    val chatOn: Boolean = false,
    val mine: MyChat = MyChat(),
    /** The decoration picker; null when the server has no decoration (or the user no chat): no entry at all. */
    val decorations: DecorationsUi? = null,
    /** The new name is on its way to the server. */
    val nameBusy: Boolean = false,
    val nameFailed: Boolean = false,
) {
    val name: String get() = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: username
    val initial: String get() = initialOf(name)
}

/**
 * Who the user is for the app: their display name (`auth.me`, changed with `auth.updateProfile`), and, when they are
 * in an organisation, their chat photo and status. One instance for the whole app, so the header buttons and the
 * Profil screen show the same thing; read again at each return to the app and each time the screen opens.
 */
@HiltViewModel
class MyProfileViewModel @Inject internal constructor(
    private val repository: ChatRepository,
    private val auth: AuthApi,
    private val files: ChatFiles,
    internal val media: ChatMedia,
) : ViewModel() {
    private val _state = MutableStateFlow(MyProfileState())
    val state: StateFlow<MyProfileState> = _state.asStateFlow()
    private var load: Job? = null

    fun refresh() {
        load?.cancel()
        load = viewModelScope.launch {
            val (user, seat) = coroutineScope {
                val u = async { soft { auth.authMe().bodyOrThrow().user } }
                val s = async { soft { repository.me() } }
                u.await() to s.await()
            }
            val chatOn = seat?.org != null
            val (settings, profile) = if (!chatOn) null to null else coroutineScope {
                val p = async { repository.presenceSettingsOrNull() }
                val f = async { seat?.userId?.let { id -> repository.myProfile(id) } }
                p.await() to f.await()
            }
            _state.update {
                it.copy(
                    loaded = true,
                    username = user?.username ?: it.username,
                    displayName = if (user != null) user.displayName else it.displayName,
                    chatOn = chatOn,
                    mine = if (it.mine.busy) it.mine else mineFrom(seat?.userId?.takeIf { chatOn }, settings, profile, it.mine),
                    decorations = decorationsFrom(seat?.features?.decorations?.takeIf { chatOn }, it.decorations),
                )
            }
        }
    }

    /** A sign-out: nothing of the last user stays. */
    fun reset() {
        load?.cancel()
        _state.value = MyProfileState()
    }

    private suspend fun <T> soft(block: suspend () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private fun mineFrom(userId: String?, settings: ChatPresenceSettings?, profile: ChatProfile?, before: MyChat) = if (userId == null) MyChat() else before.copy(
        userId = userId,
        chosen = if (settings != null) ChatStatus.of(settings.status) else before.chosen,
        effective = settings?.effective?.let { ChatStatus.of(it.status) } ?: before.effective,
        calendarDnd = settings?.calendarDnd ?: before.calendarDnd,
        photo = if (profile != null) profile.photoUrl else before.photo,
        decoration = if (profile != null) profile.decoration else before.decoration,
    )

    /** The picker as `chat.me` offers it: what was read of the others stays while the feature does. */
    private fun decorationsFrom(feature: DecorationsFeature?, before: DecorationsUi?): DecorationsUi? {
        if (feature == null || feature.available.none { it in DECORATION_IDS }) return null
        return before?.copy(version = feature.version, available = feature.available) ?: DecorationsUi(feature.version, feature.available)
    }

    /** The picker opens: who wears what is read again (the app has no `profile` event here), the user's own choice with it. */
    fun openDecorations() {
        if (_state.value.decorations == null) return
        viewModelScope.launch { readDecorations() }
    }

    private var decorationReads = 0

    private suspend fun readDecorations() {
        val seq = ++decorationReads
        val (members, directory) = coroutineScope {
            val m = async { repository.membersOrNull() }
            val d = async { repository.decorationDirectory() }
            m.await() to d.await()
        }
        // A later read was started meanwhile (the picker opened again, a choice was made): this answer may be older, drop it.
        if (seq != decorationReads) return
        _state.update { s ->
            val ui = s.decorations ?: return@update s
            val mineId = s.mine.userId
            val own = if (members != null && mineId != null) members.firstOrNull { it.id.equals(mineId, ignoreCase = true) }?.decoration else null
            val worn = if (members != null && mineId != null && !ui.busy) own else s.mine.decoration
            s.copy(
                mine = s.mine.copy(decoration = worn),
                decorations = ui.copy(
                    members = members ?: ui.members,
                    taken = directory?.let { d -> (d.taken ?: d.entries.map { it.decoration }).toSet() } ?: ui.taken,
                ),
            )
        }
    }

    /** Wears [id] (null: none). Someone else's is refused (409): the worn one stays, the lists are read again and the picker says who took it. */
    fun wearDecoration(id: String?) {
        val ui = _state.value.decorations ?: return
        if (ui.busy || _state.value.mine.decoration == id) return
        // The choice shows at once; a refusal or a failure puts the worn one back.
        val before = _state.value.mine.decoration
        _state.update { it.copy(mine = it.mine.copy(decoration = id), decorations = it.decorations?.copy(busy = true, notice = null)) }
        viewModelScope.launch {
            try {
                when (val result = repository.wearDecoration(id)) {
                    is DecorationWear.Worn -> {
                        _state.update { it.copy(mine = it.mine.copy(decoration = result.id), decorations = it.decorations?.copy(busy = false)) }
                        readDecorations()
                    }
                    is DecorationWear.Taken -> {
                        _state.update { it.copy(mine = it.mine.copy(decoration = before), decorations = it.decorations?.copy(busy = false)) }
                        readDecorations()
                        _state.update { s ->
                            s.copy(decorations = s.decorations?.copy(busy = false, notice = DecorationNotice.JustTaken(takenByName(result.by, s.decorations.members))))
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                if (e.status == 404 && e.payload?.code == "decorations_unavailable") {
                    _state.update { it.copy(mine = it.mine.copy(decoration = before), decorations = null) }
                } else {
                    _state.update { it.copy(mine = it.mine.copy(decoration = before), decorations = it.decorations?.copy(busy = false, notice = DecorationNotice.Failed)) }
                }
            } catch (_: Exception) {
                _state.update { it.copy(mine = it.mine.copy(decoration = before), decorations = it.decorations?.copy(busy = false, notice = DecorationNotice.Failed)) }
            }
        }
    }

    fun dismissDecorationNotice() = _state.update { it.copy(decorations = it.decorations?.copy(notice = null)) }

    /** Sets the display name; blank clears it (the username shows then). */
    fun saveName(name: String) {
        val before = _state.value
        if (before.nameBusy) return
        val clean = name.trim().takeIf { it.isNotEmpty() }
        _state.update { it.copy(nameBusy = true, nameFailed = false) }
        viewModelScope.launch {
            try {
                val saved = auth.authUpdateProfile(AuthUpdateProfileRequest(displayName = clean)).bodyOrThrow().displayName
                _state.update { it.copy(displayName = saved, nameBusy = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(nameBusy = false, nameFailed = true) }
            }
        }
    }

    fun dismissNameError() = _state.update { it.copy(nameFailed = false) }

    /** Chooses what the others see: [status], or null to follow the app being open (« Automatique »). */
    fun setStatus(status: ChatStatus?) {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(chosen = status, busy = true, error = null)) }
        viewModelScope.launch {
            try {
                val settings = repository.updatePresence(status, setStatus = true, calendarDnd = null)
                _state.update { it.copy(mine = it.mine.afterSettings(settings)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Profile))) }
            }
        }
    }

    /** « Ne pas déranger pendant mes événements ». */
    fun setCalendarDnd(on: Boolean) {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(calendarDnd = on, busy = true, error = null)) }
        viewModelScope.launch {
            try {
                val settings = repository.updatePresence(null, setStatus = false, calendarDnd = on)
                _state.update { it.copy(mine = it.mine.afterSettings(settings)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Profile))) }
            }
        }
    }

    private fun MyChat.afterSettings(settings: ChatPresenceSettings) = copy(
        chosen = ChatStatus.of(settings.status),
        effective = settings.effective?.let { ChatStatus.of(it.status) } ?: effective,
        calendarDnd = settings.calendarDnd,
        busy = false,
        error = null,
    )

    /** The photo picked at [uri], sent as a JPEG: shown in the chat only. */
    fun setPhoto(uri: String) {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(busy = true, error = null)) }
        viewModelScope.launch {
            try {
                val jpeg = files.photoJpeg(uri)
                val profile = repository.uploadPhoto(jpeg.toRequestBody("image/jpeg".toMediaType()))
                _state.update { s -> s.copy(mine = s.mine.copy(photo = profile.photoUrl, busy = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Photo))) }
            }
        }
    }

    fun removePhoto() {
        val before = _state.value.mine
        if (before.busy) return
        _state.update { it.copy(mine = before.copy(busy = true, error = null)) }
        viewModelScope.launch {
            try {
                repository.deletePhoto()
                _state.update { s -> s.copy(mine = s.mine.copy(photo = null, busy = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(mine = before.copy(error = e.toChatError(ChatError.Profile))) }
            }
        }
    }

    fun dismissProfileError() = _state.update { it.copy(mine = it.mine.copy(error = null)) }
}
