package io.selfhostr.plimail.core.network

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class UnfinishedMovesTest {
    private val ends = mutableListOf<String>()

    @Test
    fun `whoever is still there gets the end, and nobody else is told`() = runTest {
        val moves = UnfinishedMoves(backgroundScope)
        assertEquals(1, moves.toTheEnd({ ends += "left" }) { delay(10); 1 })
        assertEquals("off", runCatching { moves.toTheEnd({ ends += "left" }) { throw IOException("off") } }.exceptionOrNull()?.message)
        assertEquals(emptyList<String>(), ends)
    }

    @Test
    fun `left in between, the work goes on and its end is told, but not after a sign-out`() = runTest {
        val moves = UnfinishedMoves(backgroundScope)
        for (out in listOf(false, true)) {
            for (failure in listOf(null, IOException("off"))) {
                val caller = launch {
                    moves.toTheEnd({ ends += "left ${it?.message}" }) {
                        delay(10)
                        ends += "done"
                        failure?.let { throw it }
                    }
                }
                runCurrent()
                caller.cancel()
                runCurrent()
                if (out) moves.forget()
                advanceUntilIdle()
                delay(20)
            }
        }
        assertEquals(listOf("done", "left null", "done", "left off"), ends)
    }
}
