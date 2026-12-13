package io.selfhostr.plimail.core.designsystem

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class LabelsTest {
    @Test
    fun `labels are added without duplicates and removed`() {
        assertEquals(listOf("b", "c"), withLabels(listOf("a", "b"), add = listOf("b", "c"), remove = listOf("a")))
        assertEquals(listOf("a"), withLabels(emptyList(), add = listOf("a", "a"), remove = emptyList()))
    }

    @Test
    fun `a label is on all, on none or on some of the messages`() {
        val current = listOf(listOf("a", "b"), listOf("a"))
        assertEquals(true, labelState("a", current))
        assertEquals(null, labelState("b", current))
        assertEquals(false, labelState("c", current))
    }

    @Test
    fun `a tap cycles on, off, and back to some for a partial label`() {
        assertEquals(true, nextLabelChoice(false, initial = false))
        assertEquals(false, nextLabelChoice(true, initial = false))
        assertEquals(true, nextLabelChoice(null, initial = null))
        assertEquals(false, nextLabelChoice(true, initial = null))
        assertEquals(null, nextLabelChoice(false, initial = null))
    }

    @Test
    fun `the diff only holds what changes`() {
        val current = listOf(listOf("a", "b"), listOf("a"))
        // a stays on, b (some) is put on all, c is put on, d was never touched.
        val (add, remove) = labelDiff(current, mapOf("a" to true, "b" to true, "c" to true, "d" to null))
        assertEquals(listOf("b", "c"), add)
        assertEquals(emptyList<String>(), remove)
        val (add2, remove2) = labelDiff(current, mapOf("a" to false, "b" to null))
        assertEquals(emptyList<String>(), add2)
        assertEquals(listOf("a"), remove2)
    }
}
