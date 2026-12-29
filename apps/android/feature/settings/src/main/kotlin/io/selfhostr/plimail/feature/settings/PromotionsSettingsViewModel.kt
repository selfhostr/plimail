package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.PromoFailure
import io.selfhostr.plimail.feature.maillist.data.PromoWork
import io.selfhostr.plimail.feature.maillist.data.PromotionsRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class PromoRow(
    val accountId: String,
    val name: String,
    val color: Long,
    val on: Boolean,
    val available: Boolean,
    /** `gmail`, `jmap` or `read_only`. */
    val reason: String? = null,
    val trial: Boolean = false,
    val folderMissing: Boolean = false,
    val byProvider: Boolean = false,
    /** Why the last change was refused. */
    val failure: PromoFailure? = null,
    val busy: Boolean = false,
)

/** The one question asked after a change of the switch. */
sealed interface PromoQuestion {
    val accountId: String
    val count: Int

    /** On: file the mails of the last 30 days too? */
    data class FileRecent(override val accountId: String, override val count: Int) : PromoQuestion

    /** Off: put what was filed back in the inbox? */
    data class PutBack(override val accountId: String, override val count: Int) : PromoQuestion
}

data class PromoSettingsUiState(
    val loading: Boolean = true,
    val failed: Boolean = false,
    val offline: Boolean = false,
    val accounts: List<PromoRow> = emptyList(),
    val question: PromoQuestion? = null,
    val work: PromoWork? = null,
)

interface PromoActions {
    fun back() {}
    fun retry() {}
    fun toggle(accountId: String, on: Boolean) {}
    fun accept() {}
    fun decline() {}
}

/** Réglages > Promotions: one switch per account. */
@HiltViewModel
class PromotionsSettingsViewModel @Inject constructor(
    private val promotions: PromotionsRepository,
    private val mail: MailRepository,
) : ViewModel() {
    private data class Local(
        val loading: Boolean = true,
        val failed: Boolean = false,
        val busy: String? = null,
        val failures: Map<String, PromoFailure> = emptyMap(),
        val question: PromoQuestion? = null,
    )

    private val local = MutableStateFlow(Local())

    val state: StateFlow<PromoSettingsUiState> =
        combine(promotions.state, mail.accounts, mail.online, promotions.work, local) { known, accounts, online, work, l ->
            val rows = accounts.orEmpty().mapNotNull { a ->
                val p = known?.account(a.id) ?: return@mapNotNull null
                PromoRow(
                    accountId = a.id,
                    name = a.name.ifBlank { a.emailAddress },
                    color = colorOf(a.color),
                    on = p.on,
                    available = p.available,
                    reason = p.reason,
                    trial = p.mode == "trial",
                    folderMissing = p.on && p.folderMissing,
                    byProvider = p.sortedByProvider,
                    failure = l.failures[a.id],
                    busy = l.busy == a.id,
                )
            }
            PromoSettingsUiState(
                loading = known == null && l.loading,
                failed = known == null && !l.loading && l.failed,
                offline = !online,
                accounts = rows,
                question = l.question,
                work = work,
            )
        }.stateIn(viewModelScope, SharingStarted.Eagerly, PromoSettingsUiState())

    fun refresh() {
        viewModelScope.launch {
            local.update { it.copy(loading = true, failed = false) }
            if (mail.accounts.value == null) runCatching { mail.refreshAccounts() }
            val ok = promotions.refresh()
            local.update { it.copy(loading = false, failed = !ok) }
        }
    }

    fun toggle(accountId: String, on: Boolean) {
        if (!mail.online.value || local.value.busy != null) return
        local.update { it.copy(busy = accountId, failures = it.failures - accountId) }
        viewModelScope.launch {
            val failure = promotions.setMode(accountId, on)
            var question: PromoQuestion? = null
            if (failure == null) {
                // The list of folders changed: the menu shows the new one.
                mail.refreshFoldersQuietly(accountId)
                question = if (on) {
                    promotions.recentCount(accountId).takeIf { it > 0 }?.let { PromoQuestion.FileRecent(accountId, it) }
                } else {
                    promotions.state.value?.account(accountId)?.filed?.takeIf { it > 0 }?.let { PromoQuestion.PutBack(accountId, it) }
                }
            }
            local.update {
                it.copy(
                    busy = null,
                    failures = if (failure != null) it.failures + (accountId to failure) else it.failures,
                    question = question,
                )
            }
        }
    }

    fun accept() {
        val question = local.value.question ?: return
        local.update { it.copy(question = null) }
        if (!mail.online.value) return
        when (question) {
            is PromoQuestion.FileRecent -> promotions.fileRecent(question.accountId)
            is PromoQuestion.PutBack -> promotions.putBack(question.accountId)
        }
    }

    fun decline() = local.update { it.copy(question = null) }

    private fun colorOf(hex: String?): Long =
        hex?.removePrefix("#")?.takeIf { it.length == 6 }?.toLongOrNull(16)?.let { 0xFF000000 or it } ?: 0xFF7DA9FF
}
