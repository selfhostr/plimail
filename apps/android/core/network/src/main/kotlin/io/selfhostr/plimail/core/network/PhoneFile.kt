package io.selfhostr.plimail.core.network

import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream

/**
 * Opens a file of the phone to send it. The app that holds it may refuse or fail with anything (a SecurityException once
 * the file has moved, an IllegalStateException...), and a request body is read on a thread of OkHttp, where only an
 * IOException is an answer: any other one ends the app. So each becomes an IOException, when it opens and while it is read.
 */
fun openPhoneFile(open: () -> InputStream): InputStream = PhoneFileStream(asIo(open))

private class PhoneFileStream(input: InputStream) : FilterInputStream(input) {
    override fun read(): Int = asIo { super.read() }

    override fun read(b: ByteArray, off: Int, len: Int): Int = asIo { super.read(b, off, len) }

    override fun close() = asIo { super.close() }
}

private inline fun <T> asIo(work: () -> T): T = try {
    work()
} catch (e: RuntimeException) {
    throw IOException("the file cannot be read", e)
}
