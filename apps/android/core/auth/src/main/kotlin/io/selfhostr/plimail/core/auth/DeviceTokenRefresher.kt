package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.time.Clock
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

/** What [DeviceTokenRefresher.refreshIfDue] did. */
enum class RefreshOutcome {
    /** Signed out, or the token is recent enough. */
    NotDue,
    Refreshed,

    /** Offline or a server error: the current token stays, the next start or foreground tries again. */
    Failed,

    /** `401 invalid_token`: the token is dead, the session is gone (the app shows the sign-in). */
    SignedOut,
}

/**
 * Swaps the device token for a new one (`auth.deviceRefresh`, specs/api/auth.md#authdevicerefresh), at start
 * and on coming back to the foreground when the last one is a day old or the token ends in less than 7 days.
 *
 * One refresh at a time ([mutex]): a second caller waits, then finds the token fresh. The new token is written
 * to the encrypted store before the client stops sending the old one. An answer lost on the way (network cut)
 * is sent again once with the old token, still inside the server's 5 minutes of grace, so the device keeps a
 * token that works; past that the old token would revoke the device.
 */
@Singleton
class DeviceTokenRefresher @Inject constructor(
    private val api: AuthApi,
    private val sessions: SessionRepository,
    private val clock: Clock,
) {
    private val mutex = Mutex()

    /** Waited before the one retry of a lost answer; well inside the 5 minutes of grace. */
    internal var retryDelayMillis: Long = 3_000

    fun isDue(session: StoredSession, now: Long = clock.millis()): Boolean {
        val refreshed = session.refreshedAt ?: return true
        if (now - refreshed >= DAY) return true
        val end = session.expiresAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: return false
        return end - now < EARLY
    }

    suspend fun refreshIfDue(): RefreshOutcome = mutex.withLock {
        val session = sessions.session ?: return@withLock RefreshOutcome.NotDue
        if (!isDue(session)) return@withLock RefreshOutcome.NotDue
        val sentAt = clock.millis()
        var retried = false
        while (true) {
            try {
                val body = api.authDeviceRefresh().bodyOrThrow()
                sessions.tokenRefreshed(session, body.token, body.expiresAt, clock.millis())
                return@withLock RefreshOutcome.Refreshed
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                if (e.status == 401) {
                    // The interceptor signs out on `invalid_token`; any other 401 means the same for a token.
                    if (sessions.session == session) sessions.signOut()
                    return@withLock RefreshOutcome.SignedOut
                }
                return@withLock RefreshOutcome.Failed
            } catch (e: IOException) {
                // The answer may have been lost after the server swapped the token: the old one has 5 minutes.
                if (retried || clock.millis() - sentAt + retryDelayMillis >= GRACE) return@withLock RefreshOutcome.Failed
                retried = true
                delay(retryDelayMillis)
            } catch (e: kotlinx.serialization.SerializationException) {
                return@withLock RefreshOutcome.Failed
            }
        }
        @Suppress("UNREACHABLE_CODE")
        RefreshOutcome.Failed
    }

    companion object {
        const val DAY = 24L * 60 * 60 * 1000
        const val EARLY = 7 * DAY
        const val GRACE = 5L * 60 * 1000
    }
}
