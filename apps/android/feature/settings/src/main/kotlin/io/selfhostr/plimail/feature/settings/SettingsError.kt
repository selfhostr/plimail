package io.selfhostr.plimail.feature.settings

import androidx.annotation.StringRes
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.meansNoServer
import java.io.IOException

enum class SettingsError(@StringRes val message: Int) {
    Network(R.string.settings_error_network),
    Load(R.string.settings_error_load),
    Save(R.string.settings_error_save),
    Delete(R.string.settings_error_delete),
    NameRequired(R.string.settings_error_name_required),
    NotFound(R.string.settings_error_not_found),
    Discover(R.string.settings_error_discover),
    Test(R.string.settings_error_test),
    SignInRefused(R.string.settings_account_test_failed),
    SessionEnded(R.string.settings_error_session_ended),
    Locked(R.string.settings_error_locked),
    TooMany(R.string.settings_error_too_many),
    AlreadyThere(R.string.settings_error_already_there),
    AddUnknown(R.string.settings_error_add_unknown),

    /** Google's form says how to get a password: only what to check is left to say. */
    GoogleRefused(R.string.settings_signin_google_refused),

    // What a connection test says of a refused side, by code, in the web's words (`codes` of its account strings).
    ProbeAuthFailed(R.string.settings_probe_auth_failed),
    ProbeConnection(R.string.settings_probe_connection),
    ProbeImapOffPersonal(R.string.settings_probe_ms_imap_disabled_personal),
    ProbeImapOffWork(R.string.settings_probe_ms_imap_disabled_work),
    ProbeReauth(R.string.settings_probe_oauth_reauth),
    ProbeAppConfig(R.string.settings_probe_oauth_app_config),
    ;

    companion object {
        /** The sentence of a failed probe's [code]; a code this app does not know reads as `connection`, as the contract says. */
        fun forProbe(code: String?): SettingsError = when (code) {
            "auth_failed" -> ProbeAuthFailed
            "ms_imap_disabled_personal" -> ProbeImapOffPersonal
            "ms_imap_disabled_work" -> ProbeImapOffWork
            "oauth_reauth" -> ProbeReauth
            "oauth_app_config" -> ProbeAppConfig
            else -> ProbeConnection
        }
    }
}

internal fun Throwable.toSettingsError(fallback: SettingsError): SettingsError = when {
    this is IOException -> SettingsError.Network
    this is ApiException && status == 404 -> SettingsError.NotFound
    this is ApiException && status == 401 -> SettingsError.SessionEnded
    this is ApiException && status == 423 -> SettingsError.Locked
    this is ApiException && status == 429 -> SettingsError.TooMany
    else -> fallback
}

/** Runs [block], rethrowing cancellation, and gives the error of anything else. */
internal suspend fun <T> attempt(fallback: SettingsError, block: suspend () -> T): Result<T> = try {
    Result.success(block())
} catch (e: kotlinx.coroutines.CancellationException) {
    throw e
} catch (e: Exception) {
    // The server says these three in English only: the app's own sentence instead.
    val said = (e as? ApiException)?.takeIf { it.status !in setOf(401, 423, 429) }?.payload?.error?.takeIf { it.isNotBlank() }
    Result.failure(SettingsFailure(e.toSettingsError(fallback), said, lost = e.meansNoServer()))
}

/**
 * [detail] is the server's own sentence when it gave one. It is in English: the account forms never show it, they have
 * their own words for what can go wrong. [lost]: the answer is not the server's word (no network, a 5xx, a page of something
 * else), so what was asked may have been done.
 */
internal class SettingsFailure(val error: SettingsError, val detail: String? = null, val lost: Boolean = false) : Exception(error.name)

internal val Throwable.settingsDetail: String? get() = (this as? SettingsFailure)?.detail

internal val Throwable.settingsError: SettingsError get() = (this as? SettingsFailure)?.error ?: SettingsError.Load
