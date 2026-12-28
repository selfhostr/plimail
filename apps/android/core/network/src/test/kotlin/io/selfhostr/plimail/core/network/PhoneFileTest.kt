package io.selfhostr.plimail.core.network

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream

class PhoneFileTest {
    @Test
    fun `a file its app refuses is an IOException, when it opens and while it is read`() {
        val refused = assertThrows<IOException> { openPhoneFile { throw SecurityException("Permission Denial") } }
        assertTrue(refused.cause is SecurityException)
        val cut = object : InputStream() {
            override fun read(): Int = throw IllegalStateException("gone")
        }
        assertThrows<IOException> { openPhoneFile { cut }.read(ByteArray(8)) }
        // What is an answer already stays the one it is.
        assertThrows<FileNotFoundException> { openPhoneFile { throw FileNotFoundException("x") } }
    }

    @Test
    fun `the bytes are the file's`() {
        val bytes = ByteArray(40_000) { it.toByte() }
        assertArrayEquals(bytes, openPhoneFile { bytes.inputStream() }.use { it.readBytes() })
    }
}
