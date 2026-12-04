package io.selfhostr.plimail.core.push

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.nio.ByteBuffer
import java.security.KeyPairGenerator
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class WebPushTest {
    // RFC 8291, appendix A.
    private val uaPrivate = unb64url("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94")
    private val uaPublic = unb64url("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4")
    private val authSecret = unb64url("BTBZMqHH6r4Tts7J_aSIgg")
    private val message = unb64url(
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    )
    private val rfcKeys = PushKeys.fromRaw(uaPrivate, uaPublic, authSecret)

    @Test
    fun `the message of RFC 8291 appendix A decrypts to its plaintext`() {
        val plain = WebPush.decrypt(message, rfcKeys)
        assertEquals("When I grow up, I want to be a watermelon", plain.decodeToString())
    }

    @Test
    fun `a changed byte, another auth secret or another key does not decrypt`() {
        val tampered = message.copyOf().also { it[it.size - 20] = (it[it.size - 20].toInt() xor 1).toByte() }
        assertThrows<WebPushException> { WebPush.decrypt(tampered, rfcKeys) }
        val otherAuth = PushKeys.fromRaw(uaPrivate, uaPublic, ByteArray(16))
        assertThrows<WebPushException> { WebPush.decrypt(message, otherAuth) }
        assertThrows<WebPushException> { WebPush.decrypt(message, PushKeys.generate()) }
        assertThrows<WebPushException> { WebPush.decrypt(message.copyOf(40), rfcKeys) }
    }

    @Test
    fun `a sender key off the curve is refused before any ECDH`() {
        val bad = message.copyOf().also { it[21 + 64] = (it[21 + 64].toInt() xor 1).toByte() }
        val e = assertThrows<WebPushException> { WebPush.decrypt(bad, rfcKeys) }
        assertEquals("bad sender key", e.message)
    }

    @Test
    fun `generated keys round trip through storage and decrypt a padded message of several records`() {
        val keys = PushState.fresh().keys()
        assertEquals(87, keys.p256dh.length)
        assertEquals(22, keys.authSecret.length)
        val plain = "{\"v\":1,\"type\":\"new_mail\",\"subject\":\"Café à 10 h\"}".encodeToByteArray()
        assertArrayEquals(plain, WebPush.decrypt(encrypt(plain, keys, rs = 4096, padding = 30), keys))
        assertArrayEquals(plain, WebPush.decrypt(encrypt(plain, keys, rs = 40, padding = 5), keys))
    }

    @Test
    fun `the last record must end with the last delimiter`() {
        val keys = PushKeys.generate()
        val e = assertThrows<WebPushException> { WebPush.decrypt(encrypt("x".encodeToByteArray(), keys, rs = 4096, lastDelimiter = 1), keys) }
        assertEquals("bad delimiter", e.message)
    }

    /** The sender's side (RFC 8291 §3 and RFC 8188 §2), for the cases the appendix does not cover. */
    private fun encrypt(plain: ByteArray, keys: PushKeys, rs: Int, padding: Int = 0, lastDelimiter: Int = 2): ByteArray {
        val sender = KeyPairGenerator.getInstance("EC").run {
            initialize(ECGenParameterSpec("secp256r1"))
            generateKeyPair()
        }
        val senderPublic = P256.encode(sender.public as ECPublicKey)
        val secret = KeyAgreement.getInstance("ECDH").run {
            init(sender.private)
            doPhase(P256.decode(keys.publicKey, P256.params), true)
            generateSecret()
        }
        val salt = ByteArray(16) { it.toByte() }
        val ikm = hmac(hmac(keys.auth, secret), "WebPush: info".encodeToByteArray() + byteArrayOf(0) + keys.publicKey + senderPublic + byteArrayOf(1))
        val prk = hmac(salt, ikm)
        val cek = hmac(prk, "Content-Encoding: aes128gcm".encodeToByteArray() + byteArrayOf(0, 1)).copyOf(16)
        val nonce = hmac(prk, "Content-Encoding: nonce".encodeToByteArray() + byteArrayOf(0, 1)).copyOf(12)
        // Records of rs bytes of ciphertext: rs - 16 of plaintext, of which one is the delimiter.
        val chunk = rs - 17
        val pieces = plain.toList().chunked(chunk).map { it.toByteArray() }.ifEmpty { listOf(ByteArray(0)) }
        val out = java.io.ByteArrayOutputStream()
        out.write(salt)
        out.write(ByteBuffer.allocate(4).putInt(rs).array())
        out.write(senderPublic.size)
        out.write(senderPublic)
        pieces.forEachIndexed { seq, piece ->
            val last = seq == pieces.lastIndex
            val record = piece + byteArrayOf((if (last) lastDelimiter else 1).toByte()) + ByteArray(if (last) minOf(padding, chunk - piece.size) else 0)
            val n = nonce.copyOf().also { it[11] = (it[11].toInt() xor seq).toByte() }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(cek, "AES"), GCMParameterSpec(128, n))
            out.write(cipher.doFinal(record))
        }
        return out.toByteArray()
    }

    private fun hmac(key: ByteArray, data: ByteArray) = Mac.getInstance("HmacSHA256").run {
        init(SecretKeySpec(key, "HmacSHA256"))
        doFinal(data)
    }
}
