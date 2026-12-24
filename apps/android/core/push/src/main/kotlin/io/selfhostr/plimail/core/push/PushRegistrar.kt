package io.selfhostr.plimail.core.push

import io.selfhostr.plimail.api.endpoints.PushApi
import io.selfhostr.plimail.core.network.ApiException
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
            val language = locale.language.takeIf { it.length in 2..3 && it.all(Char::isLetter) } ?: return "fr"
            val region = locale.country.takeIf { it.isNotEmpty() && it.all(Char::isLetterOrDigit) }
            return if (region != null) "$language-$region" else language
        }
    }
}

/** The user's choices on this phone, read without the network. */
data class PushChoice(val enabled: Boolean, val previews: Boolean, val senderOnly: Boolean = false) {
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
) {
    private val mutex = Mutex()

    private val _previewChoice = MutableStateFlow<NotificationPreview?>(null)

    /** The preview setting as it changes, null until it was read once: what else shows names outside the app follows it. */
    val previewChoice: StateFlow<NotificationPreview?> = _previewChoice.asStateFlow()

    /** False in a build without a Firebase project. */
    val available: Boolean get() = fcm.available

    suspend fun choice(): PushChoice = io {
        val state = store.read()
        PushChoice(enabled = state?.enabled == true && fcm.available, previews = state?.previews == true, senderOnly = state?.senderOnly == true)
    }

    suspend fun serverPush(): ServerPush = io {
        val config = api.pushConfig().bodyOrThrow()
        if (config.relayUrl.isNullOrBlank() || config.vapidPublicKey.isNullOrBlank()) ServerPush.NotConfigured else ServerPush.Ready
    }

    /** "Sur ce téléphone" on. Throws [PushNotConfiguredException] when the instance cannot push to apps. */
    suspend fun enable(previews: Boolean): Unit = locked {
        check(fcm.available) { "no Firebase project in this build" }
        val state = (store.read() ?: PushState.fresh()).copy(previews = previews)
        register(state.copy(enabled = true), fcm.token())
    }

    /** "Sur ce téléphone" off: the instance first (it must stop pushing), then the relay, best effort. */
    suspend fun disable(): Unit = locked {
        val state = store.read() ?: return@locked
        state.registration?.let { unregister(it, strict = true) }
        store.write(state.copy(enabled = false, registration = null))
        bestEffort { fcm.delete() }
    }

    /** "Afficher l'expéditeur et l'objet": registered again so the instance knows. */
    suspend fun setPreviews(on: Boolean): Unit = locked {
        val state = store.read() ?: PushState.fresh()
        if (state.enabled && fcm.available) register(state.copy(previews = on), fcm.token())
        else store.write(state.copy(previews = on))
    }

    /**
     * Aperçu des notifications. The instance is registered again only when what it sends changes ([previews]);
     * between Complet and Expéditeur seulement only this phone's choice moves.
     */
    suspend fun setPreview(preview: NotificationPreview): Unit = locked {
        val state = store.read() ?: PushState.fresh()
        val next = state.copy(previews = preview.asksServerForPreviews, senderOnly = preview == NotificationPreview.Sender)
        if (next.previews != state.previews && state.enabled && fcm.available) register(next, fcm.token()) else store.write(next)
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
        register(state, token)
    }

    /**
     * At start and on each return to the app: registers again when the FCM token changed while the app was not
     * told, when an earlier registration did not finish, or when it was made without today's [PUSH_FEATURES]. Nothing on the network otherwise.
     */
    suspend fun refresh(): Unit = locked {
        if (!fcm.available || current.bearer == null) return@locked
        val state = store.read() ?: return@locked
        if (!state.enabled) return@locked
        val token = fcm.token()
        val reg = state.registration
        if (reg != null && reg.fcmToken == token && reg.server == current.url?.toString() && reg.previews == state.previews && reg.features == PUSH_FEATURES) return@locked
        register(state, token)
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

    private suspend fun register(state: PushState, token: String) {
        val config = api.pushConfig().bodyOrThrow()
        val relayUrl = config.relayUrl?.takeIf { it.isNotBlank() }
        val vapid = config.vapidPublicKey?.takeIf { it.isNotBlank() }
        if (relayUrl == null || vapid == null) throw PushNotConfiguredException()
        val server = current.url?.toString() ?: throw IllegalStateException("signed out")
        val keys = state.keys()
        val onRelay = relay.register(relayUrl, token, vapid)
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
            if (e is ApiException && e.status == 503) throw PushNotConfiguredException()
            throw e
        }
        val old = state.registration
        store.write(state.copy(registration = PushRegistration(server, token, relayUrl, onRelay.token, device.id, state.previews, PUSH_FEATURES)))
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
}
