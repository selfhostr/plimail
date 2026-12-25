package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.AppOnScreen
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.network.isInvalidToken
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.time.Clock
import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import javax.inject.Inject
import javax.inject.Singleton

/** What [DeviceTokenRefresher.refreshIfDue] did. */
enum class RefreshOutcome {
    /** Signed out, the token is recent enough, or the app is not on the screen. */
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
 * to the encrypted store before the client stops sending the old one. An answer lost on the way (network
 * cut, or a 5xx) is asked again with the old token, backing off (3 s, 12 s, 48 s, 2 min) but only while the server's 5 minutes
 * of grace leave room for the call itself: once they are over, every request still carrying the old token
 * would revoke the device, so a short network cut must not be enough to lose it.
 */
@Singleton
class DeviceTokenRefresher @Inject constructor(
    private val api: AuthApi,
    private val sessions: SessionRepository,
    private val clock: Clock,
    private val screen: AppOnScreen = AppOnScreen(true),
) {
    private val mutex = Mutex()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val asking = AtomicBoolean()

    init {
        sessions.askAgain = { if (asking.compareAndSet(false, true)) scope.launch { askAgain() } }
    }

    /**
     * After the renewal under way, any read of the API with the kept token: refused, the session ends as for any other
     * request; no answer of the server, and nothing is concluded.
     */
    private suspend fun askAgain() {
        mutex.withLock { asking.set(false) }
        if (sessions.session == null) return
        try {
            api.authMe()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    /** The first wait before asking again after a lost answer; the next ones are [BACKOFF] times longer. */
    internal var retryDelayMillis: Long = 3_000

    fun isDue(session: StoredSession, now: Long = clock.millis()): Boolean {
        val refreshed = session.refreshedAt ?: return true
        if (now - refreshed >= DAY) return true
        val end = session.expiresAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: return false
        return end - now < EARLY
    }

    suspend fun refreshIfDue(): RefreshOutcome = mutex.withLock {
        // Never from a worker, a push or a widget (see AppOnScreen). A renewal begun on the screen may end after it is
        // left: the server has maybe replaced the token already, and the old one is good for five minutes only.
        if (!screen.now) return@withLock RefreshOutcome.NotDue
        val session = sessions.session ?: return@withLock RefreshOutcome.NotDue
        if (!isDue(session)) return@withLock RefreshOutcome.NotDue
        sessions.whileRenewing { renew(session) }
    }

    private suspend fun renew(session: StoredSession): RefreshOutcome {
        val sentAt = clock.millis()
        var attempt = 0
        while (true) {
            try {
                val body = api.authDeviceRefresh().bodyOrThrow()
                sessions.tokenRefreshed(session, body.token, body.expiresAt, clock.millis())
                return RefreshOutcome.Refreshed
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                // Any other 401 is not the API's word on this token (a Wi-Fi login page, a proxy).
                if (e.status == 401 && e.payload.isInvalidToken) {
                    if (sessions.session == session) sessions.end()
                    return RefreshOutcome.SignedOut
                }
                // After a 5xx nobody knows either: a proxy may have said it over an answer of the server.
                if (e.status < 500) return RefreshOutcome.Failed
            } catch (e: IOException) {
                // Asked again below.
            } catch (e: kotlinx.serialization.SerializationException) {
                return RefreshOutcome.Failed
            }
            // The answer may have been lost after the server swapped the token: the old one has 5 minutes.
            val wait = BACKOFF.getOrNull(attempt)?.let { it * retryDelayMillis } ?: return RefreshOutcome.Failed
            if (clock.millis() - sentAt + wait >= GRACE - CALL_MARGIN) return RefreshOutcome.Failed
            attempt++
            delay(wait)
        }
    }

    companion object {
        const val DAY = 24L * 60 * 60 * 1000
        const val EARLY = 7 * DAY
        const val GRACE = 5L * 60 * 1000

        /** Room left in the grace for the retried call itself (connect and read timeouts). */
        const val CALL_MARGIN = 60L * 1000
        private val BACKOFF = listOf(1L, 4L, 16L, 40L)
    }
}
