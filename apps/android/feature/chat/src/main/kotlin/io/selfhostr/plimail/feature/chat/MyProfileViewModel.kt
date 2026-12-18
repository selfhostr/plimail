package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthUpdateProfileRequest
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
import java.time.Instant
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
    /** A change is on its way to the server. */
    val busy: Boolean = false,
    val error: ChatError? = null,
)

/**
 * What the chat profile adds to the user's name: the custom status that has not ended (an emoji, a line and when it
 * ends) and the job title. Both are null while there is none, and the card draws only what is set.
 */
data class ProfileExtras(val customStatus: ChatCustomStatus? = null, val jobTitle: String? = null) {
    val any: Boolean get() = customStatus != null || jobTitle != null
}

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
    val extras: ProfileExtras = ProfileExtras(),
    /** The new name is on its way to the server. */
    val nameBusy: Boolean = false,
    val nameFailed: Boolean = false,
    /** The status and job title are on their way, or the server refused them (the editor says why). */
    val extrasBusy: Boolean = false,
    val extrasError: ChatError? = null,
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
                    extras = when {
                        !chatOn -> ProfileExtras()
                        it.extrasBusy || profile == null -> it.extras
                        else -> profile.extras()
                    },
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

    private fun ChatProfile.extras() = ProfileExtras(customStatus.activeAt(Instant.now())?.takeIf { it.line().isNotEmpty() }, jobTitle.cleanJob())

    private fun mineFrom(userId: String?, settings: ChatPresenceSettings?, profile: ChatProfile?, before: MyChat) = if (userId == null) MyChat() else before.copy(
        userId = userId,
        chosen = if (settings != null) ChatStatus.of(settings.status) else before.chosen,
        effective = settings?.effective?.let { ChatStatus.of(it.status) } ?: before.effective,
        calendarDnd = settings?.calendarDnd ?: before.calendarDnd,
        photo = if (profile != null) profile.photoUrl else before.photo,
    )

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

    /**
     * Saves the custom [status] (blank emoji and text: none) and the [jobTitle] (blank: none) together. The server's
     * answer is what shows; a refusal (a 400 with a code) stays in [MyProfileState.extrasError] for the editor.
     */
    fun saveExtras(status: ChatCustomStatus?, jobTitle: String?) {
        if (_state.value.extrasBusy) return
        val clean = status?.let { it.copy(emoji = it.emoji?.trim()?.takeIf(String::isNotEmpty), text = it.text.trim()) }?.takeIf { it.line().isNotEmpty() }
        _state.update { it.copy(extrasBusy = true, extrasError = null) }
        viewModelScope.launch {
            try {
                val saved = repository.updateProfile(setStatus = true, status = clean, setJob = true, jobTitle = jobTitle.cleanJob())
                _state.update { it.copy(extras = saved.extras(), extrasBusy = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(extrasBusy = false, extrasError = e.toChatError(ChatError.Profile)) }
            }
        }
    }

    fun dismissExtrasError() = _state.update { it.copy(extrasError = null) }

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
