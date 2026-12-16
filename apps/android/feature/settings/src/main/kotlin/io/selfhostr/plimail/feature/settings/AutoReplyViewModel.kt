package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AutoreplyApi
import io.selfhostr.plimail.api.models.Autoreply
import io.selfhostr.plimail.api.models.AutoreplyInput
import io.selfhostr.plimail.api.models.AutoreplySubjectMode
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId
import javax.inject.Inject

/** The out-of-office reply of one account, as the form edits it. */
data class AutoReplyForm(
    val enabled: Boolean = false,
    /** `yyyy-MM-dd` when the reply runs between two dates, else both null. */
    val startDate: String? = null,
    val endDate: String? = null,
    val timeZone: String = ZoneId.systemDefault().id,
    val customSubject: Boolean = true,
    val subject: String = "",
    val bodyText: String = "",
    val intervalDays: Int = 4,
    /** `auto`, `sieve` or `plimail`: kept as the server has it. */
    val mode: String = "auto",
    /** The server's reason when the reply cannot be turned on. */
    val engineReason: String? = null,
)

internal fun Autoreply.toForm() = AutoReplyForm(
    enabled = enabled,
    startDate = startDate,
    endDate = endDate,
    timeZone = timeZone,
    customSubject = subjectMode != AutoreplySubjectMode.REPLY,
    subject = subject,
    bodyText = bodyText,
    intervalDays = intervalDays,
    mode = mode.value,
    engineReason = engineReason?.takeIf { it.isNotBlank() },
)

internal fun AutoReplyForm.toInput() = AutoreplyInput(
    enabled = enabled,
    startDate = startDate,
    endDate = endDate,
    timeZone = timeZone,
    subjectMode = if (customSubject) AutoreplySubjectMode.CUSTOM else AutoreplySubjectMode.REPLY,
    subject = subject,
    bodyText = bodyText,
    intervalDays = intervalDays.toBigDecimal(),
    mode = io.selfhostr.plimail.api.models.AutoreplyMode.decode(mode),
)

data class AutoReplyUiState(
    val accounts: List<MailAccount> = emptyList(),
    val accountId: String? = null,
    val form: AutoReplyForm? = null,
    val loading: Boolean = true,
    val saving: Boolean = false,
    val saved: Boolean = false,
    val error: SettingsError? = null,
    val detail: String? = null,
) {
    val useDates: Boolean get() = form?.let { it.startDate != null || it.endDate != null } == true
}

/** Répondeur d'absence: one account at a time (`/api/autoreply/{accountId}`). */
@HiltViewModel
class AutoReplyViewModel @Inject constructor(
    private val api: AutoreplyApi,
    private val accountsApi: AccountsApi,
) : ViewModel() {
    private val _state = MutableStateFlow(AutoReplyUiState())
    val state: StateFlow<AutoReplyUiState> = _state.asStateFlow()
    private var loadJob: Job? = null

    init {
        start()
    }

    fun start() {
        _state.update { it.copy(loading = true, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Load) { accountsApi.accountsList().bodyOrThrow().map { it.toMailAccount() } }
                .onSuccess { list ->
                    _state.update { it.copy(accounts = list) }
                    val first = list.firstOrNull()
                    if (first == null) _state.update { it.copy(loading = false) } else select(first.id)
                }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun select(accountId: String) {
        loadJob?.cancel()
        _state.update { it.copy(accountId = accountId, form = null, loading = true, saved = false, error = null, detail = null) }
        loadJob = viewModelScope.launch {
            attempt(SettingsError.Load) { api.autoreplyGet(accountId).bodyOrThrow().toForm() }
                .onSuccess { f -> _state.update { it.copy(form = f, loading = false) } }
                .onFailure { e -> _state.update { it.copy(loading = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }

    fun edit(change: (AutoReplyForm) -> AutoReplyForm) = _state.update { s ->
        s.form?.let { s.copy(form = change(it), saved = false, error = null, detail = null) } ?: s
    }

    /** "Entre deux dates" on starts with today and a week later; off clears both. */
    fun setUseDates(on: Boolean) = edit {
        if (on) {
            val today = LocalDate.now()
            it.copy(startDate = it.startDate ?: today.toString(), endDate = it.endDate ?: today.plusDays(7).toString())
        } else {
            it.copy(startDate = null, endDate = null)
        }
    }

    /** « Du »: an end before the new start moves with it, as the iOS end picker starts at the start. */
    fun setStart(day: String) = edit { f ->
        val end = f.endDate?.takeIf { e -> runCatching { LocalDate.parse(e) >= LocalDate.parse(day) }.getOrDefault(true) } ?: day
        f.copy(startDate = day, endDate = end)
    }

    /** « Au »: never before « Du ». */
    fun setEnd(day: String) = edit { f ->
        val start = f.startDate
        val later = if (start != null && runCatching { LocalDate.parse(day) < LocalDate.parse(start) }.getOrDefault(false)) start else day
        f.copy(endDate = later)
    }

    fun setInterval(days: Int) = edit { it.copy(intervalDays = days.coerceIn(INTERVAL)) }

    fun save() {
        val s = _state.value
        val id = s.accountId ?: return
        val form = s.form ?: return
        if (s.saving) return
        _state.update { it.copy(saving = true, saved = false, error = null, detail = null) }
        viewModelScope.launch {
            attempt(SettingsError.Save) { api.autoreplyUpdate(id, form.toInput()).bodyOrThrow().toForm() }
                .onSuccess { f -> _state.update { if (it.accountId == id) it.copy(saving = false, saved = true, form = f) else it.copy(saving = false) } }
                .onFailure { e -> _state.update { it.copy(saving = false, error = e.settingsError, detail = e.settingsDetail) } }
        }
    }
}

/** The days between two replies to one sender, as the iOS stepper and the server allow them. */
internal val INTERVAL = 1..30
