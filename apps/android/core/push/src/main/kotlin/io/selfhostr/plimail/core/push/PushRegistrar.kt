package io.selfhostr.plimail.core.push

import io.selfhostr.plimail.core.network.NetworkMonitor
import java.time.Clock
import java.time.Instant
import io.selfhostr.plimail.api.endpoints.PushApi
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.isSwitchedOff
import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton

/** What `push.registerDevice` says of the app: its version and the user's locale (BCP 47, `fr-CH`). */
data class PushAppInfo(val version: String, val locale: String) {
    companion object {
        /** Language and region only: the contract takes at most four subtags, and extensions are not wording. */
        fun localeTag(locale: Locale = Locale.getDefault()): String {
            val language = locale.language.takeIf { it.length in 2..3 && it.all(Char::isLetter) } ?: return "en"
            val region = locale.country.takeIf { it.isNotEmpty() && it.all(Char::isLetterOrDigit) }
            return if (region != null) "$language-$region" else language
        }
    }
}

/** The user's choices on this phone, read without the network. */
data class PushChoice(val enabled: Boolean, val previews: Boolean, val senderOnly: Boolean = false, val problem: PushProblem? = null) {
    val preview: NotificationPreview get() = NotificationPreview.of(previews, senderOnly)
}

/**
 * What a new-mail notification shows (Réglages › Notifications › Aperçu des notifications, as on iOS): the sender
 * and the subject, the sender only, or « Nouveau message ». Chosen on this phone. Only [Hidden] keeps the instance
 * from putting the sender and the subject into the push; [Sender] drops the subject here.
 */
enum class NotificationPreview {
    Full,
    Sender,
    Hidden,
    ;

    val asksServerForPreviews: Boolean get() = this != Hidden

    companion object {
        fun of(previews: Boolean, senderOnly: Boolean): NotificationPreview = when {
            !previews -> Hidden
            senderOnly -> Sender
            else -> Full
        }
    }
}

/** Whether the instance can push to the apps at all (`push.config`). */
enum class ServerPush { Ready, NotConfigured }

/** The instance has no relay or no VAPID keys (`relayUrl: null`, or 503 to a registration). */
class PushNotConfiguredException : Exception("Native push is not configured on this server")

/**
 * The native push of this install (specs/api/push.md): `push.config`, the relay's `POST /register` with the
 * FCM token, then `push.registerDevice` with the endpoint and the keys; the reverse to stop. One operation at
 * a time. Only the switch of Réglages turns it on; a sign-out forgets it all (keys included), so the next
 * user of the phone starts from nothing.
 */
@Singleton
class PushRegistrar @Inject constructor(
    private val api: PushApi,
    private val devices: PushDeviceApi,
    private val relay: PushRelayClient,
    private val store: PushStore,
    private val fcm: FcmTokens,
    private val current: CurrentServer,
    private val app: PushAppInfo,
    private val clock: Clock = Clock.systemUTC(),
    private val network: NetworkMonitor? = null,
) {
    private val mutex = Mutex()

    private val _previewChoice = MutableStateFlow<NotificationPreview?>(null)

    /** The preview setting as it changes, null until it was read once: what else shows names outside the app follows it. */
    val previewChoice: StateFlow<NotificationPreview?> = _previewChoice.asStateFlow()

    /** False in a build without a Firebase project. */
    val available: Boolean get() = fcm.available

    suspend fun choice(): PushChoice = io {
        val state = store.read()
        PushChoice(enabled = state?.enabled == true && fcm.available, previews = state?.previews == true, senderOnly = state?.senderOnly == true, problem = state?.problem)
    }

    suspend fun serverPush(): ServerPush = io {
        val config = api.pushConfig().bodyOrThrow()
        if (config.relayUrl.isNullOrBlank() || config.vapidPublicKey.isNullOrBlank()) ServerPush.NotConfigured else ServerPush.Ready
    }

    /** "Sur ce téléphone" on. Throws [PushNotConfiguredException] when the instance cannot push to apps. */
    suspend fun enable(previews: Boolean): Unit = locked {
        check(fcm.available) { "no Firebase project in this build" }
        val state = asked(store.read() ?: PushState.fresh()).copy(previews = previews)
        register(state.copy(enabled = true), token(state))
    }

    /** The user asks: whoever took this phone off before, it goes back on. */
    private fun asked(state: PushState) = state.copy(registration = state.registration?.copy(gone = false))

    /** « Réactiver », when the settings say that this phone gets nothing any more. Throws as [enable]. */
    suspend fun repair() = enable(previews = choice().previews)

    /** "Sur ce téléphone" off: the instance first (it must stop pushing), then the relay, best effort. */
    suspend fun disable(): Unit = locked {
        val state = store.read() ?: return@locked
        state.registration?.let { unregister(it, strict = true) }
        store.write(state.copy(enabled = false, registration = null, problem = null, lost = 0))
        bestEffort { fcm.delete() }
    }

    /** "Afficher l'expéditeur et l'objet": registered again so the instance knows. */
    suspend fun setPreviews(on: Boolean): Unit = locked {
        val state = store.read() ?: PushState.fresh()
        if (state.enabled && fcm.available) register(asked(state).copy(previews = on), fcm.token())
        else store.write(state.copy(previews = on))
    }

    /**
     * Aperçu des notifications. The instance is registered again only when what it sends changes ([previews]);
     * between Complet and Expéditeur seulement only this phone's choice moves.
     */
    suspend fun setPreview(preview: NotificationPreview): Unit = locked {
        val state = store.read() ?: PushState.fresh()
        val next = state.copy(previews = preview.asksServerForPreviews, senderOnly = preview == NotificationPreview.Sender)
        if (next.previews != state.previews && state.enabled && fcm.available) register(asked(next), fcm.token()) else store.write(next)
    }

    /** The choice the notifications follow, read at each push. */
    fun preview(): NotificationPreview = readOrNull()?.let { NotificationPreview.of(it.previews, it.senderOnly) } ?: NotificationPreview.Hidden

    /**
     * « Aucun » was chosen (or the choice cannot be read now): the reminders the phone sets itself name nothing either.
     * False on a phone where notifications were never set up: there was no choice.
     */
    fun hidesContent(): Boolean = try {
        store.read()?.let { NotificationPreview.of(it.previews, it.senderOnly) == NotificationPreview.Hidden } ?: false
    } catch (_: PushStoreUnavailableException) {
        true
    }

    /** FCM rotated the token: the relay and the instance learn the new one. */
    suspend fun onNewToken(token: String): Unit = locked {
        val state = store.read() ?: return@locked
        if (!state.enabled || current.bearer == null) return@locked
        if (state.registration?.fcmToken == token && state.registration.server == current.url?.toString()) return@locked
        if (offline || tooSoon(state)) return@locked
        attempt(state) { token }
    }

    /**
     * At start, on each return to the app and every few hours ([PushCheck]): registers again when the FCM token or the
     * server changed, when an earlier registration did not finish or was made without today's [PUSH_FEATURES]. Otherwise,
     * once a week and after an update, asks the instance whether it still holds the registration ([check]). Nothing on
     * the network the rest of the time, nor offline, nor within an hour of the last time.
     */
    suspend fun refresh(): Unit = locked {
        if (!fcm.available || current.bearer == null) return@locked
        val state = store.read() ?: return@locked
        if (!state.enabled || offline || tooSoon(state)) return@locked
        val reg = state.registration
        val token = try {
            fcm.token()
        } catch (e: FcmUnavailableException) {
            // A registration in place still works without the services answering now.
            if (works(state, null)) return@locked
            attempt(state) { throw e }
            return@locked
        }
        when {
            !works(state, token) || reg?.previews != state.previews || reg.features != PUSH_FEATURES -> attempt(state) { token(state) }
            checkDue(state) -> check(state, reg)
        }
    }

    private val offline: Boolean get() = network?.online?.value == false

    /** A clock set back does not hold anything up. */
    private fun tooSoon(state: PushState): Boolean = clock.millis() - state.triedAt in 0 until HOUR_MS

    private fun checkDue(state: PushState): Boolean =
        state.checkedVersion != app.version || state.nextCheckAt - clock.millis() !in 1..WEEK_MS

    /** As far as this phone knows: registered on this server, with [token] (null: not known now). */
    private fun works(state: PushState, token: String?): Boolean = state.registration.let {
        it != null && !it.stale && it.server == current.url?.toString() && (token == null || it.fcmToken == token)
    }

    /** The FCM token; a new one when a registration with this one was lost twice in a row: FCM itself no longer knows it. */
    private suspend fun token(state: PushState): String {
        val token = fcm.token()
        val reg = state.registration
        if (state.lost < 2 || reg?.stale != true || reg.fcmToken != token) return token
        bestEffort { fcm.delete() }
        return fcm.token()
    }

    /**
     * One registration made by the app itself; noted before it starts, so that nothing makes it try twice in an hour. A
     * failure is kept for the settings when this phone gets nothing meanwhile. Whatever the reason, the instance's list is
     * read first ([listed]: it just was): a phone the user took off is not put back because its FCM token changed.
     */
    private suspend fun attempt(state: PushState, listed: Boolean = false, token: suspend () -> String) {
        var trying = state.copy(triedAt = clock.millis())
        store.write(trying)
        try {
            val reg = trying.registration
            if (!listed && reg != null && !reg.gone && reg.server == current.url?.toString()) {
                if (devices.list().bodyOrThrow().devices.none { it.id == reg.installId }) {
                    trying = trying.copy(registration = reg.copy(stale = true, gone = true), lost = trying.lost + 1)
                    store.write(trying)
                }
            }
            register(trying, token())
        } catch (e: RemovedElsewhereException) {
            store.write(trying.copy(enabled = false, registration = null, lost = 0, problem = PushProblem.Removed))
            state.registration?.let { r -> bestEffort { relay.unregister(r.relayUrl, r.relayToken, r.fcmToken) } }
            bestEffort { fcm.delete() }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!works(trying, null)) {
                store.write(trying.copy(problem = PushProblem.NotRegistered))
            }
            throw e
        }
    }

    /**
     * One call: what the instance holds. It drops an install in silence when the relay or FCM says it is gone, and keeps
     * one that its new push key or relay no longer reaches (an older server does not say those two).
     */
    private suspend fun check(state: PushState, reg: PushRegistration) {
        val asking = state.copy(triedAt = clock.millis())
        store.write(asking)
        val held = devices.list().bodyOrThrow()
        val mine = held.devices.firstOrNull { it.id == reg.installId }
        val stale = asking.copy(registration = reg.copy(stale = true, gone = mine == null))
        if (mine == null) {
            val lost = stale.copy(lost = state.lost + 1)
            // Kept at once: whatever happens next, the phone knows that it gets nothing.
            store.write(lost)
            return attempt(lost, listed = true) { token(lost) }
        }
        val said = held.vapidPublicKey != null && held.relayUrl != null
        val moved = said && (held.relayUrl != reg.relayUrl || reg.vapid != null && held.vapidPublicKey != reg.vapid)
        if (moved) {
            store.write(stale)
            return attempt(stale, listed = true) { token(stale) }
        }
        val pushed = mine.lastPushAt?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0
        // The relay forgets a registration nothing goes through: a quiet one is made again, which it takes for a use.
        val unsure = said && reg.vapid == null
        if (unsure || mine.previews != state.previews || clock.millis() - maxOf(pushed, reg.registeredAt) > QUIET_MS) return attempt(asking, listed = true) { token(asking) }
        store.write(
            asking.copy(
                nextCheckAt = clock.millis() + WEEK_MS,
                checkedVersion = app.version,
                lost = if (pushed > reg.registeredAt) 0 else state.lost,
                problem = null,
            ),
        )
    }

    /** Before `auth.logout`, still signed in: unregistered everywhere, keys forgotten. Never throws. */
    suspend fun signOut(): Unit = locked {
        val state = readOrNull() ?: return@locked
        state.registration?.let { unregister(it, strict = false) }
        forgetLocally()
    }

    /**
     * Signed out without [signOut] (a dead token): the instance cannot be told, it drops the install itself
     * with the token. The relay and the keys go here. Never throws.
     */
    suspend fun forget(): Unit = locked {
        val state = readOrNull()
        // The keys first, unreadable or not: a push that comes while the relay answers shows nothing any more.
        bestEffort { store.clear() }
        if (state == null) return@locked
        state.registration?.let { r -> bestEffort { relay.unregister(r.relayUrl, r.relayToken, r.fcmToken) } }
        forgetLocally()
    }

    /** The keys a push decrypts with, while push is on. */
    fun decryptionKeys(): PushKeys? = readOrNull()?.takeIf { it.enabled }?.keys()

    /**
     * When the instance no longer had this phone ([PushRegistration.gone]), the relay tells why: it gives a phone it still knows the
     * endpoint it had. Then nobody found it dead, it was taken off on purpose, and stays off ([RemovedElsewhereException]).
     */
    private suspend fun register(state: PushState, token: String) {
        val config = api.pushConfig().bodyOrThrow()
        val relayUrl = config.relayUrl?.takeIf { it.isNotBlank() }
        val vapid = config.vapidPublicKey?.takeIf { it.isNotBlank() }
        if (relayUrl == null || vapid == null) throw PushNotConfiguredException()
        val server = current.url?.toString() ?: throw IllegalStateException("signed out")
        val keys = state.keys()
        val gone = state.registration?.takeIf { it.gone }
        if (gone != null && (gone.fcmToken != token || gone.relayUrl != relayUrl || (gone.vapid ?: vapid) != vapid)) {
            // The relay knows the phone as it was: asked so first, or what changed since would hide a removal.
            val before = try {
                relay.register(gone.relayUrl, gone.fcmToken, gone.vapid ?: vapid)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // No reason known, no registration: asked again later. But not of a relay the server has left, which may never
                // answer again: the one it names now has the last word.
                if (gone.relayUrl == relayUrl) throw e
                null
            }
            if (before != null) {
                if (gone.relayToken == before.token) throw RemovedElsewhereException()
                bestEffort { relay.unregister(gone.relayUrl, before.token, gone.fcmToken) }
            }
        }
        val onRelay = relay.register(relayUrl, token, vapid)
        if (gone?.relayToken == onRelay.token) throw RemovedElsewhereException()
        val device = try {
            devices.register(
                RegisterDeviceBody(
                    platform = "android",
                    endpoint = onRelay.endpoint,
                    keys = RegisterDeviceKeys(p256dh = keys.p256dh, auth = keys.authSecret),
                    appVersion = app.version,
                    locale = app.locale,
                    previews = state.previews,
                    // Every registration: one without `features` clears them, and no reminder or chat message is pushed.
                    features = PUSH_FEATURES,
                ),
            ).bodyOrThrow().device
        } catch (e: Exception) {
            // The relay endpoint is useless without the instance; the previous one (if any) is left as it was.
            if (onRelay.token != state.registration?.relayToken) bestEffort { relay.unregister(relayUrl, onRelay.token, token) }
            if (e is ApiException && e.isSwitchedOff) throw PushNotConfiguredException()
            throw e
        }
        val old = state.registration
        val now = clock.millis()
        store.write(
            state.copy(
                registration = PushRegistration(server, token, relayUrl, onRelay.token, device.id, state.previews, PUSH_FEATURES, vapid, now),
                // One made again after a loss is looked at sooner.
                nextCheckAt = now + if (state.lost > 0) DAY_MS else WEEK_MS,
                checkedVersion = app.version,
                problem = null,
            ),
        )
        // The token rotated: the old endpoint is dead; drop its install and its relay entry rather than wait for a 410.
        if (old != null && old.relayToken != onRelay.token) {
            if (old.installId != device.id) bestEffort { api.pushUnregisterDevice(old.installId).bodyOrThrow() }
            bestEffort { relay.unregister(old.relayUrl, old.relayToken, old.fcmToken) }
        }
    }

    /** [strict]: the instance must have dropped it (404 is fine); the relay is always best effort. */
    private suspend fun unregister(r: PushRegistration, strict: Boolean) {
        try {
            api.pushUnregisterDevice(r.installId).bodyOrThrow()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (strict && !(e is ApiException && e.status == 404)) throw e
        }
        bestEffort { relay.unregister(r.relayUrl, r.relayToken, r.fcmToken) }
    }

    private suspend fun forgetLocally() {
        bestEffort { store.clear() }
        if (fcm.available) bestEffort { fcm.delete() }
    }

    private fun readOrNull(): PushState? = try {
        store.read()
    } catch (e: PushStoreUnavailableException) {
        null
    }

    private suspend fun <T> locked(block: suspend () -> T): T = io {
        mutex.withLock {
            try {
                block()
            } finally {
                _previewChoice.value = preview()
            }
        }
    }

    private suspend fun <T> io(block: suspend () -> T): T = withContext(Dispatchers.IO) { block() }

    private suspend fun bestEffort(block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Best effort: what is left over is dropped by the other side on its next 404 or 410.
        }
    }

    private companion object {
        const val HOUR_MS = 3_600_000L
        const val DAY_MS = 24 * HOUR_MS
        const val WEEK_MS = 7 * DAY_MS

        /** Well before the relay's 60 days for a registration that never got a push. */
        const val QUIET_MS = 30 * DAY_MS
    }
}

/** The user took this phone off the notifications, from another device. */
private class RemovedElsewhereException : Exception()
