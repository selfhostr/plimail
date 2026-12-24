package io.selfhostr.plimail.core.auth

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The PIN's verifier and the count of tries, on their own (specs/mobile-offline.md). */
class PinVaultTest {
    private val store = InMemoryPinStore()
    private val cipher = SoftwareCipher()
    private val vault = PinVault(store, cipher, rounds = 1_000)

    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    @Test
    fun `the hash is PBKDF2-HMAC-SHA256, slow enough`() {
        // RFC 7914, section 11.
        val expected = "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc" +
            "49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783"
        assertEquals(expected, hex(pinHash("passwd", "salt".encodeToByteArray(), 1, 512)))
        assertTrue(PinVault.ROUNDS >= 600_000)
    }

    @Test
    fun `right and wrong, a new salt each time, nothing readable on the disk`() {
        vault.keep("d1", "1234")
        val first = store.record.sealed!!
        assertEquals(PinCheck.Right, vault.check("d1", "1234"))
        assertEquals(PinCheck.Wrong, vault.check("d1", "1235"))
        assertEquals(PinCheck.Wrong, vault.check("d1", "12345"))
        assertFalse(store.record.toString().contains("1234"))
        // The same PIN again: its verifier stays; made anew, it differs.
        vault.keep("d1", "1234")
        assertEquals(first, store.record.sealed)
        val hashes = List(2) {
            vault.clear()
            vault.keep("d1", "1234")
            cipher.open(java.util.Base64.getDecoder().decode(store.record.sealed!!)).decodeToString()
        }
        assertNotEquals(hashes[0].substringBefore("rounds"), hashes[1].substringBefore("rounds"))
        assertNotEquals(hashes[0].substringAfter("rounds"), hashes[1].substringAfter("rounds"))
    }

    @Test
    fun `another device sign-in finds nothing, not even the count`() {
        vault.keep("d1", "1234")
        vault.begin("d1")
        assertFalse(vault.hasVerifier("d2"))
        assertEquals(PinCheck.Unknown, vault.check("d2", "1234"))
        assertEquals(1, vault.begin("d2"))
    }

    @Test
    fun `a key lost is no verifier for good, a busy Keystore only for now`() {
        vault.keep("d1", "1234")
        vault.begin("d1")
        cipher.busy = true
        assertEquals(PinCheck.Unknown, vault.check("d1", "1234"))
        vault.keep("d1", "1234")
        cipher.busy = false
        assertEquals(PinCheck.Right, vault.check("d1", "1234"))

        cipher.lose()
        assertEquals(PinCheck.Unknown, vault.check("d1", "1234"))
        assertNull(store.record.sealed)
        // The tries made before still count.
        assertEquals(1, store.record.tries)
    }

    @Test
    fun `the version goes and comes with its verifier`() {
        vault.bind("d1", "v1")
        assertNull(store.record.version)
        vault.keep("d1", "1234", version = { "v1" })
        val aside = vault.setAside("d1")
        assertEquals(PinRecord("d1"), store.record)
        vault.putBack("d1", aside, vault.generation)
        assertEquals("v1", store.record.version)
        vault.match("d1", "v1")
        assertTrue(vault.hasVerifier("d1"))
        vault.match("d1", "v2")
        assertEquals(PinRecord("d1"), store.record)
        // Not known to be this PIN's: no version makes it so.
        vault.keep("d1", "1234")
        vault.match("d1", "v2", sure = false)
        assertFalse(vault.hasVerifier("d1"))
    }

    @Test
    fun `a disk that refuses the write allows no check`() {
        vault.keep("d1", "1234")
        val full = object : PinStore {
            override fun read() = store.read()
            override fun write(record: PinRecord) = false
        }
        val stuck = PinVault(full, cipher, rounds = 1_000)
        assertNull(stuck.begin("d1"))
        assertEquals(PinCheck.NotWritten, stuck.check("d1", "1234"))
    }

    @Test
    fun `a verifier made for a PIN that changed meanwhile is not written`() {
        val since = vault.generation
        vault.clear()
        vault.keep("d1", "1234", since)
        assertFalse(vault.hasVerifier("d1"))
    }

    @Test
    fun `refused by the server five times without a sign-out, one try is left without it`() {
        repeat(7) { vault.begin("d1") }
        assertEquals(5, store.record.tries)
        assertFalse(vault.spent("d1"))
        vault.keep("d1", "1234")
        assertEquals(5, vault.begin("d1"))
        vault.check("d1", "0000")
        assertTrue(vault.spent("d1"))
        assertFalse(vault.spent("d2"))
    }

    @Test
    fun `a PIN of another length, or one refused by the server, was changed elsewhere`() {
        vault.keep("d1", "1234")
        vault.forgetUnlessLength("d1", 4)
        vault.forgetIfOpens("d1", "0000")
        assertTrue(vault.hasVerifier("d1"))
        vault.forgetIfOpens("d1", "1234")
        assertFalse(vault.hasVerifier("d1"))
        vault.keep("d1", "1234")
        vault.forgetUnlessLength("d1", 6)
        assertFalse(vault.hasVerifier("d1"))
    }
}
