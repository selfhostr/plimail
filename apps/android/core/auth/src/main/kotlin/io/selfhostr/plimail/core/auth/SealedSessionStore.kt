package io.selfhostr.plimail.core.auth

import kotlinx.serialization.json.Json
import java.util.Base64

/** Where the sealed session is kept (private SharedPreferences in the app). */
interface SessionBlob {
    fun get(): String?
    fun put(value: String)
    fun remove()
}

/** Seals and opens the session bytes (the Keystore in the app). */
interface SessionCipher {
    fun seal(plain: ByteArray): ByteArray

    /** Throws [SessionCorruptException] when [sealed] can never be opened; anything else is a passing failure. */
    fun open(sealed: ByteArray): ByteArray
}

/** The sealed session will never open: its key is gone or invalidated, or the data is damaged. */
class SessionCorruptException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** The session could not be read for now (the Keystore not ready, busy); it is still stored, try again later. */
class SessionUnavailableException(cause: Throwable) : Exception("The session store is temporarily unavailable", cause)

/**
 * The session, sealed by [cipher] and kept in [blob]. A read that fails for good (a key lost after a restore on
 * another phone, a fingerprint change, damaged data) wipes it: signed out. A read that fails for a passing
 * reason is tried again [attempts] times, [waitMillis] apart, then throws [SessionUnavailableException] and
 * keeps the blob: the device token must not be lost because the Keystore was slow at boot.
 */
class SealedSessionStore(
    private val blob: SessionBlob,
    private val cipher: SessionCipher,
    private val attempts: Int = 3,
    private val waitMillis: Long = 150,
    private val sleep: (Long) -> Unit = Thread::sleep,
) : SessionStore {
    private val json = Json { ignoreUnknownKeys = true }

    override fun read(): StoredSession? {
        val stored = blob.get() ?: return null
        var last: Exception? = null
        repeat(attempts) { attempt ->
            if (attempt > 0) sleep(waitMillis)
            try {
                val sealed = Base64.getDecoder().decode(stored)
                val plain = cipher.open(sealed)
                return json.decodeFromString(StoredSession.serializer(), plain.decodeToString())
            } catch (e: SessionCorruptException) {
                return wiped()
            } catch (e: IllegalArgumentException) {
                // Not base64, or a JSON that is not a session (SerializationException is one): damaged for good.
                return wiped()
            } catch (e: Exception) {
                last = e
            }
        }
        throw SessionUnavailableException(last!!)
    }

    private fun wiped(): StoredSession? {
        clear()
        return null
    }

    override fun write(session: StoredSession) {
        val sealed = cipher.seal(json.encodeToString(StoredSession.serializer(), session).encodeToByteArray())
        blob.put(Base64.getEncoder().encodeToString(sealed))
    }

    override fun clear() = blob.remove()
}
