package io.selfhostr.plimail.core.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.core.content.edit
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The session in private SharedPreferences, encrypted with AES-256-GCM under a key that never leaves the
 * Android Keystore (hardware backed where the device has it). Not `EncryptedSharedPreferences`: that library
 * is deprecated, and one value needs no more than this. The rules of reading (what wipes, what only waits)
 * are in [SealedSessionStore].
 */
fun KeystoreSessionStore(context: Context): SessionStore =
    SealedSessionStore(SharedPreferencesSessionBlob(context), KeystoreSessionCipher("plimail.session.key"))

private class SharedPreferencesSessionBlob(private val context: Context) : SessionBlob {
    // Asked for each time: [remove] may delete the file.
    private val prefs get() = context.getSharedPreferences(NAME, Context.MODE_PRIVATE)

    override fun get(): String? = prefs.getString(KEY, null)

    // Committed, not applied: a refreshed token must be on disk before the old one stops being sent.
    override fun put(value: String) = prefs.edit(commit = true) { putString(KEY, value) }

    // Gone even from a full disk: the session must never outlive its lock.
    override fun remove() = context.wipePreferences(NAME)

    private companion object {
        const val NAME = "plimail.session"
        const val KEY = "session"
    }
}

/**
 * AES-256-GCM under the Keystore key [alias], which cannot leave it. Sorts what goes wrong: a key gone or invalidated,
 * or a value that does not authenticate, is [SessionCorruptException] (the blob will never open again); any
 * other error (the Keystore not ready at boot, StrongBox busy) is left as it is, a passing failure.
 */
internal class KeystoreSessionCipher(private val alias: String) : SessionCipher {
    override fun seal(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
        return cipher.iv + cipher.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
        if (sealed.size <= IV_SIZE) throw SessionCorruptException("too short")
        try {
            val key = key(create = false) ?: throw SessionCorruptException("no key")
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV_SIZE))
            return cipher.doFinal(sealed, IV_SIZE, sealed.size - IV_SIZE)
        } catch (e: KeyPermanentlyInvalidatedException) {
            throw SessionCorruptException("key invalidated", e)
        } catch (e: AEADBadTagException) {
            throw SessionCorruptException("bad tag", e)
        }
    }

    /** The key; on reading, a missing key is not made (a new one could not open the old blob anyway). */
    private fun key(create: Boolean): SecretKey? {
        // Up to Android 11, a Keystore that does not answer says « no such key » too: asked again before it is
        // believed, since a key lost signs out, and a new one made in its place would lose it for good.
        repeat(LOOKS) { look ->
            if (look > 0) Thread.sleep(LOOK_AGAIN_MS)
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            (keyStore.getKey(alias, null) as? SecretKey)?.let { return it }
        }
        if (!create) return null
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_SIZE = 12
        const val LOOKS = 3
        const val LOOK_AGAIN_MS = 100L
    }
}
