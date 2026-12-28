package io.selfhostr.plimail.core.auth

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * The Keystore key behind the biometric unlock. A successful prompt only counts when it hands back a cipher
 * of this key that works ([verify]): the key needs a strong biometric for every use, and a fingerprint or
 * face enrolled after it was made destroys it, so someone who adds their own finger to the phone does not
 * open Plimail with it. The PIN stays the way in, and once accepted makes a key for the fingers and faces of that moment.
 */
interface BiometricKeys {
    /** Makes the key when the user turns the biometric unlock on; false when the phone cannot. */
    fun create(): Boolean

    fun delete()

    /**
     * A cipher for the prompt's CryptoObject, or null: no key, or a new enrollment destroyed it. Throws when the
     * Keystore does not answer for now: the key is still there.
     */
    fun cipher(): Cipher?

    /** The cipher the prompt handed back works: the user did authenticate with a strong biometric. */
    fun verify(cipher: Cipher?): Boolean
}

class KeystoreBiometricKeys : BiometricKeys {
    override fun create(): Boolean = try {
        delete()
        val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        }
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).run {
            init(builder.build())
            generateKey()
        }
        true
    } catch (e: GeneralSecurityException) {
        false
    } catch (e: IllegalStateException) {
        // No strong biometric enrolled, or no secure lock screen.
        false
    }

    override fun delete() {
        runCatching { keyStore().deleteEntry(ALIAS) }
    }

    override fun cipher(): Cipher? = try {
        val key = keyStore().getKey(ALIAS, null) as? SecretKey
        key?.let { Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, it) } }
    } catch (e: KeyPermanentlyInvalidatedException) {
        delete()
        null
    } catch (e: UnrecoverableKeyException) {
        // How some versions say « invalidated » when the key is read; with a cause, the Keystore only failed.
        if (e.cause != null) throw e
        delete()
        null
    }

    override fun verify(cipher: Cipher?): Boolean = cipher != null && runCatching { cipher.doFinal(CHALLENGE) }.isSuccess

    private fun keyStore() = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    private companion object {
        const val ALIAS = "plimail.lock.biometric"
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        val CHALLENGE = byteArrayOf(0x70, 0x6c, 0x69)
    }
}

/** For tests: a software key; [invalidate] plays a new fingerprint enrolled on the phone, [busy] a Keystore not ready, [broken] one that fails. */
class InMemoryBiometricKeys(private val available: Boolean = true) : BiometricKeys {
    private var key: SecretKey? = null
    var busy = false
    var broken = false

    override fun create(): Boolean {
        check(!broken)
        if (!available) return false
        key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        return true
    }

    override fun delete() {
        key = null
    }

    fun invalidate() = delete()

    override fun cipher(): Cipher? = key?.also { check(!busy) }?.let { Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, it) } }

    override fun verify(cipher: Cipher?): Boolean = cipher != null && runCatching { cipher.doFinal(byteArrayOf(1)) }.isSuccess
}
