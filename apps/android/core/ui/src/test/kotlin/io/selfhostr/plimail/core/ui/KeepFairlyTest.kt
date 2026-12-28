package io.selfhostr.plimail.core.ui

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Test

class KeepFairlyTest {
    @Test
    fun `one that repeats leaves room for the others, and the order stays`() {
        val all = List(1000) { "a$it" } + "b0" + "c0" + "b1"
        val kept = all.keepFairly(6, series = { it.first() })
        assertEquals(listOf("a0", "a1", "a2", "b0", "c0", "b1"), kept)
        assertEquals(listOf("a0", "b0"), all.keepFairly(9, series = { it.first() }) { it.endsWith("0") && it.length == 2 && it != "c0" })
        val few = listOf("a", "b")
        assertSame(few, few.keepFairly(2, series = { it }))
    }
}
