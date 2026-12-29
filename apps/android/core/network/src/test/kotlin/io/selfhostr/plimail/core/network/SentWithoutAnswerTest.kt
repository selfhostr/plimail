package io.selfhostr.plimail.core.network

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

@OptIn(ExperimentalCoroutinesApi::class)
class SentWithoutAnswerTest {
    private val server = mutableMapOf<String, String>()
    private var answer: () -> Unit = {}
    private val tries = SentWithoutAnswer<String>(settleMs = 8_000) { content ->
        answer()
        server.filterValues { it == content }.keys
    }

    private suspend fun lost(content: String, arrives: Boolean) {
        val failure = runCatching {
            tries.send(content) {
                if (arrives) server["id${server.size}"] = content
                throw SocketTimeoutException()
            }
        }
        assertTrue(failure.exceptionOrNull() is SocketTimeoutException)
    }

    @Test
    fun `a try that arrived is found, and not an identical one of before`() = runTest {
        server["old"] = "a"
        lost("a", arrives = false)
        assertNull(tries.arrived())
        server["new"] = "a"
        assertEquals(SentWithoutAnswer.Arrived("a", "new"), tries.arrived())
    }

    @Test
    fun `one still on its way is waited for`() = runTest {
        lost("a", arrives = false)
        answer = { if (currentTime >= 3_000) server["late"] = "a" }
        assertEquals("late", tries.arrived()?.id)
    }

    @Test
    fun `an earlier try is still known after another one was sent`() = runTest {
        lost("a", arrives = false)
        assertNull(tries.arrived())
        lost("b", arrives = false)
        server["late"] = "a"
        assertEquals(SentWithoutAnswer.Arrived("a", "late"), tries.arrived())
    }

    @Test
    fun `without a server to ask, it says so each time`() = runTest {
        lost("a", arrives = true)
        answer = { throw IOException() }
        repeat(2) { assertTrue(runCatching { tries.arrived() }.exceptionOrNull() is LookFailedException) }
        answer = {}
        assertEquals("id0", tries.arrived()?.id)
    }

    @Test
    fun `a server that cannot say is told once, then the person decides`() = runTest {
        answer = { throw ApiException(500, ErrorPayload(error = "Failed")) }
        lost("a", arrives = true)
        assertTrue(runCatching { tries.arrived() }.exceptionOrNull() is CannotTellException)
        assertNull(tries.arrived())
    }

    @Test
    fun `nothing is sent when what is there cannot be read first`() = runTest {
        answer = { throw SocketTimeoutException() }
        var sent = false
        assertTrue(runCatching { tries.send("a") { sent = true } }.exceptionOrNull() is SocketTimeoutException)
        assertFalse(sent)
        assertFalse(tries.inDoubt)
    }

    @Test
    fun `a refusal leaves nothing to look for`() = runTest {
        runCatching { tries.send("a") { throw ApiException(400, ErrorPayload(error = "Invalid dates")) } }
        assertFalse(tries.inDoubt)
    }

    @Test
    fun `what leaves a doubt and what does not`() {
        val error = ErrorPayload(error = "x")
        listOf(SocketTimeoutException(), IOException(), ApiException(502, null), ApiException(504, null), ApiException(500, error), ApiException(503, null), ApiException(408, null), ApiException(408, error))
            .forEach { assertTrue(it.leavesDoubt(), "$it") }
        listOf(
            UnknownHostException(), ConnectException(), ApiException(400, error), ApiException(409, error), ApiException(413, null),
            ApiException(503, ErrorPayload(error = "off", code = "caldav_read_only")),
        ).forEach { assertFalse(it.leavesDoubt(), "$it") }
    }

    @Test
    fun `no connection leaves a doubt only when it is for a request sent a second time`() {
        val refused = java.net.ConnectException()
        assertFalse(refused.leavesDoubt())
        assertFalse(java.net.ConnectException().apply { addSuppressed(refused) }.leavesDoubt())
        for (last in listOf(java.net.ConnectException(), java.net.UnknownHostException())) {
            last.addSuppressed(java.io.IOException("unexpected end of stream"))
            assertTrue(last.leavesDoubt())
        }
    }
}
