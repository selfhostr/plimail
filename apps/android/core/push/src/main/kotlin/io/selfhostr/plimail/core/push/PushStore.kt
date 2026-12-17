package io.selfhostr.plimail.core.push

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.core.content.edit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.KeyStore
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * What this phone knows of its push: the keys the instance encrypts for, the user's choices, and the
 * registration on the relay and the instance (null while not registered).
 */
@Serializable
data class PushState(
    /** PKCS#8, base64url. */
    val privateKey: String,
    /** Uncompressed P-256 point, base64url (`keys.p256dh`). */
    val publicKey: String,
    /** 16 bytes, base64url (`keys.auth`). */
    val auth: String,
    /** "Sur ce téléphone". */
    val enabled: Boolean = false,
    /** The instance puts the sender and the subject into the push (`previews` of `push.registerDevice`). */
    val previews: Boolean = false,
    /** With [previews]: the notification shows the sender and leaves the subject out (« Expéditeur seulement »). */
    val senderOnly: Boolean = false,
    val registration: PushRegistration? = null,
) {
    fun keys(): PushKeys = PushKeys.decode(unb64url(privateKey), unb64url(publicKey), unb64url(auth))

    companion object {
        fun fresh(keys: PushKeys = PushKeys.generate()) =
            PushState(b64url(keys.privateKey.encoded), keys.p256dh, keys.authSecret)
    }
}

/** Registered: the FCM token given to the relay, the relay's endpoint token, the instance's install id. */
@Serializable
data class PushRegistration(
    /** The instance it was registered on (`CurrentServer.url`). */
    val server: String,
    val fcmToken: String,
    val relayUrl: String,
    val relayToken: String,
    val installId: String,
    val previews: Boolean,
    /** The `features` sent with it; empty for a registration made before the app knew any. */
    val features: List<String> = emptyList(),
)

interface PushStore {
    /** Null when nothing is stored. Throws [PushStoreUnavailableException] when it cannot be read for now. */
    fun read(): PushState?
    fun write(state: PushState)
    fun clear()
}

class PushStoreUnavailableException(cause: Throwable) : Exception("The push store is temporarily unavailable", cause)

class InMemoryPushStore(var state: PushState? = null) : PushStore {
    override fun read() = state
    override fun write(state: PushState) {
        this.state = state
    }
    override fun clear() {
        state = null
    }
}

/** Seals and opens the stored bytes (the Keystore in the app). */
interface PushCipher {
    fun seal(plain: ByteArray): ByteArray

    /** Throws [PushCorruptException] when [sealed] can never be opened; anything else is a passing failure. */
    fun open(sealed: ByteArray): ByteArray
}

class PushCorruptException(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * [PushState] sealed by [cipher], as `SealedSessionStore` keeps the session. Unlike the session, what cannot
 * be opened for good is simply wiped: new keys and a new registration repair it, the next time the user (or
 * the start-up refresh) registers.
 */
class SealedPushStore(
    private val get: () -> String?,
    private val put: (String?) -> Unit,
    private val cipher: PushCipher,
) : PushStore {
    private val json = Json { ignoreUnknownKeys = true }

    override fun read(): PushState? {
        val stored = get() ?: return null
        return try {
            json.decodeFromString(PushState.serializer(), cipher.open(Base64.getDecoder().decode(stored)).decodeToString())
        } catch (e: PushCorruptException) {
            clear()
            null
        } catch (e: IllegalArgumentException) {
            // Not base64, or not a PushState (SerializationException is one).
            clear()
            null
        } catch (e: Exception) {
            throw PushStoreUnavailableException(e)
        }
    }

    override fun write(state: PushState) {
        val sealed = cipher.seal(json.encodeToString(PushState.serializer(), state).encodeToByteArray())
        put(Base64.getEncoder().encodeToString(sealed))
    }

    override fun clear() = put(null)
}

/** In private SharedPreferences, AES-256-GCM under the Keystore key `plimail.push.key`. */
fun KeystorePushStore(context: Context): PushStore {
    val prefs = context.getSharedPreferences("plimail.push", Context.MODE_PRIVATE)
    return SealedPushStore(
        get = { prefs.getString("state", null) },
        put = { value -> prefs.edit(commit = true) { if (value == null) remove("state") else putString("state", value) } },
        cipher = KeystorePushCipher(),
    )
}

private class KeystorePushCipher : PushCipher {
    override fun seal(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
        return cipher.iv + cipher.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
        if (sealed.size <= IV_SIZE) throw PushCorruptException("too short")
        try {
            val key = key(create = false) ?: throw PushCorruptException("no key")
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV_SIZE))
            return cipher.doFinal(sealed, IV_SIZE, sealed.size - IV_SIZE)
        } catch (e: KeyPermanentlyInvalidatedException) {
            throw PushCorruptException("key invalidated", e)
        } catch (e: AEADBadTagException) {
            throw PushCorruptException("bad tag", e)
        }
    }

    private fun key(create: Boolean): SecretKey? {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        if (!create) return null
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val ALIAS = "plimail.push.key"
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_SIZE = 12
    }
}
