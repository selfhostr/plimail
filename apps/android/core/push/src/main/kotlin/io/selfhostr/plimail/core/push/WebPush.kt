package io.selfhostr.plimail.core.push

import java.math.BigInteger
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECFieldFp
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The keys a Web Push sender encrypts for (RFC 8291): a P-256 key pair and a 16-byte auth secret. The private
 * key is a software key (ECDH in the Keystore needs API 31): it is kept sealed by a Keystore key instead
 * ([KeystorePushStore]).
 */
class PushKeys(val privateKey: ECPrivateKey, val publicKey: ByteArray, val auth: ByteArray) {
    init {
        require(publicKey.size == 65 && publicKey[0] == 0x04.toByte()) { "uncompressed P-256 point expected" }
        require(auth.size == 16) { "16-byte auth secret expected" }
    }

    /** `keys.p256dh` of `push.registerDevice`. */
    val p256dh: String get() = b64url(publicKey)
    val authSecret: String get() = b64url(auth)

    companion object {
        fun generate(random: SecureRandom = SecureRandom()): PushKeys {
            val generator = KeyPairGenerator.getInstance("EC")
            generator.initialize(ECGenParameterSpec("secp256r1"), random)
            val pair = generator.generateKeyPair()
            val auth = ByteArray(16).also(random::nextBytes)
            return PushKeys(pair.private as ECPrivateKey, P256.encode(pair.public as ECPublicKey), auth)
        }

        /** From the PKCS#8 private key, as stored. */
        fun decode(pkcs8: ByteArray, publicKey: ByteArray, auth: ByteArray): PushKeys {
            val key = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(pkcs8)) as ECPrivateKey
            return PushKeys(key, publicKey, auth)
        }

        /** From the raw private scalar (the test vectors of RFC 8291 are given this way). */
        fun fromRaw(d: ByteArray, publicKey: ByteArray, auth: ByteArray): PushKeys {
            val key = KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger(1, d), P256.params)) as ECPrivateKey
            return PushKeys(key, publicKey, auth)
        }
    }
}

/** A push that does not decrypt: wrong keys, damaged, or not `aes128gcm`. */
class WebPushException(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * Decrypts an `aes128gcm` Web Push message (RFC 8188 content coding, keyed as RFC 8291 says): the header
 * (salt, record size, the sender's ephemeral public key), ECDH with our key, HKDF with the auth secret, then
 * AES-128-GCM record by record and the padding removed.
 */
object WebPush {
    private const val TAG_SIZE = 16
    private const val HEADER_SIZE = 21

    fun decrypt(body: ByteArray, keys: PushKeys): ByteArray {
        if (body.size < HEADER_SIZE) throw WebPushException("too short")
        val salt = body.copyOfRange(0, 16)
        val rs = ((body[16].toInt() and 0xff) shl 24) or ((body[17].toInt() and 0xff) shl 16) or
            ((body[18].toInt() and 0xff) shl 8) or (body[19].toInt() and 0xff)
        val idLength = body[20].toInt() and 0xff
        // A negative rs is one above 2^31: far beyond any push, refused as well.
        if (rs < TAG_SIZE + 2) throw WebPushException("bad record size")
        if (idLength != 65 || body.size < HEADER_SIZE + idLength + TAG_SIZE + 1) throw WebPushException("bad key id")
        val senderKey = body.copyOfRange(HEADER_SIZE, HEADER_SIZE + idLength)
        val ciphertext = body.copyOfRange(HEADER_SIZE + idLength, body.size)
        try {
            val secret = KeyAgreement.getInstance("ECDH").run {
                init(keys.privateKey)
                doPhase(P256.decode(senderKey, keys.privateKey.params), true)
                generateSecret()
            }
            // RFC 8291 §3.4: the auth secret and both public keys go into the input keying material.
            val prkKey = hmac(keys.auth, secret)
            val ikm = hmac(prkKey, "WebPush: info".encodeToByteArray() + 0 + keys.publicKey + senderKey + 1)
            // RFC 8188 §2.2 and §2.3, with that IKM.
            val prk = hmac(salt, ikm)
            val cek = hmac(prk, "Content-Encoding: aes128gcm".encodeToByteArray() + 0 + 1).copyOf(16)
            val nonce = hmac(prk, "Content-Encoding: nonce".encodeToByteArray() + 0 + 1).copyOf(12)
            return records(ciphertext, rs, cek, nonce)
        } catch (e: GeneralSecurityException) {
            throw WebPushException("does not decrypt", e)
        } catch (e: IllegalArgumentException) {
            throw WebPushException("bad sender key", e)
        }
    }

    private fun records(ciphertext: ByteArray, rs: Int, cek: ByteArray, nonce: ByteArray): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        var offset = 0
        var seq = 0L
        while (offset < ciphertext.size) {
            val end = minOf(offset + rs, ciphertext.size)
            val last = end == ciphertext.size
            if (end - offset < TAG_SIZE + 1) throw WebPushException("truncated record")
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(cek, "AES"), GCMParameterSpec(128, recordNonce(nonce, seq)))
            val plain = cipher.doFinal(ciphertext, offset, end - offset)
            // The data, a delimiter (2 on the last record, 1 before), then zeros.
            var i = plain.size - 1
            while (i >= 0 && plain[i] == 0.toByte()) i--
            if (i < 0) throw WebPushException("no delimiter")
            val delimiter = plain[i].toInt()
            if (delimiter != (if (last) 2 else 1)) throw WebPushException("bad delimiter")
            out.write(plain, 0, i)
            offset = end
            seq++
        }
        return out.toByteArray()
    }

    /** The nonce of record [seq]: its sequence number XORed into the last bytes (RFC 8188 §2.3). */
    private fun recordNonce(nonce: ByteArray, seq: Long): ByteArray {
        val n = nonce.copyOf()
        for (k in 0 until 8) n[11 - k] = (n[11 - k].toInt() xor ((seq ushr (8 * k)).toInt() and 0xff)).toByte()
        return n
    }

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(key, "HmacSHA256"))
            doFinal(data)
        }

    private operator fun ByteArray.plus(byte: Int): ByteArray = this + byteArrayOf(byte.toByte())
}

/** P-256 points in the uncompressed form Web Push uses (0x04, X, Y). */
internal object P256 {
    /** The curve's parameters, from the platform rather than written out. */
    val params: ECParameterSpec by lazy {
        KeyPairGenerator.getInstance("EC").run {
            initialize(ECGenParameterSpec("secp256r1"))
            (generateKeyPair().public as ECPublicKey).params
        }
    }

    fun encode(key: ECPublicKey): ByteArray =
        byteArrayOf(0x04) + fixed(key.w.affineX) + fixed(key.w.affineY)

    /** Refuses a point off the curve: ECDH with our static key on such a point would leak it bit by bit. */
    fun decode(bytes: ByteArray, params: ECParameterSpec): ECPublicKey {
        require(bytes.size == 65 && bytes[0] == 0x04.toByte()) { "not an uncompressed point" }
        val x = BigInteger(1, bytes.copyOfRange(1, 33))
        val y = BigInteger(1, bytes.copyOfRange(33, 65))
        val p = (params.curve.field as ECFieldFp).p
        require(x < p && y < p) { "coordinate out of range" }
        val rhs = x.pow(3).add(params.curve.a.multiply(x)).add(params.curve.b).mod(p)
        require(y.pow(2).mod(p) == rhs) { "point not on the curve" }
        return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), params)) as ECPublicKey
    }

    private fun fixed(n: BigInteger): ByteArray {
        val raw = n.toByteArray()
        return when {
            raw.size == 32 -> raw
            raw.size > 32 -> raw.copyOfRange(raw.size - 32, raw.size)
            else -> ByteArray(32 - raw.size) + raw
        }
    }
}

internal fun b64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

internal fun unb64url(text: String): ByteArray = Base64.getUrlDecoder().decode(text.trimEnd('='))
