package io.selfhostr.plimail.feature.settings

import androidx.annotation.StringRes
import io.selfhostr.plimail.core.network.ApiException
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
    Result.failure(SettingsFailure(e.toSettingsError(fallback), said))
}

/** [detail] is the server's own sentence (a refused address, a failed login) when it gave one. */
internal class SettingsFailure(val error: SettingsError, val detail: String? = null) : Exception(error.name)

internal val Throwable.settingsDetail: String? get() = (this as? SettingsFailure)?.detail

internal val Throwable.settingsError: SettingsError get() = (this as? SettingsFailure)?.error ?: SettingsError.Load
