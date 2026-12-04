package io.selfhostr.plimail.core.ui

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class UndoCenterTest {
    private val text = ToastText(res = 1)

    private fun TestScope.center() = UndoCenter(backgroundScope, 6_000)

    @Test
    fun `a held action reaches the server only when its window ends`() = runTest {
        val center = center()
        val sent = mutableListOf<List<String>>()
        center.hold(text, listOf("m1")) { sent += listOf("m1") }
        assertEquals(setOf("m1"), center.hidden.value)
        assertTrue(center.toast.value!!.undoable)
        advanceTimeBy(5_999)
        runCurrent()
        assertTrue(sent.isEmpty())
        advanceTimeBy(2)
        runCurrent()
        assertEquals(listOf(listOf("m1")), sent)
        assertNull(center.toast.value)
        assertTrue(center.hidden.value.isEmpty())
    }

    @Test
    fun `Annuler puts a held action back without any server call`() = runTest {
        val center = center()
        var sent = false
        var reverted = false
        center.hold(text, listOf("m1"), revert = { reverted = true }) { sent = true }
        assertTrue(center.undo())
        advanceTimeBy(10_000)
        runCurrent()
        assertFalse(sent)
        assertTrue(reverted)
        assertTrue(center.hidden.value.isEmpty())
        assertNull(center.toast.value)
    }

    @Test
    fun `a new action sends the held one at once`() = runTest {
        val center = center()
        val sent = mutableListOf<String>()
        center.hold(text, listOf("m1")) { sent += "m1" }
        center.hold(text, listOf("m2")) { sent += "m2" }
        runCurrent()
        assertEquals(listOf("m1"), sent)
        // « Annuler » now takes back the second one only.
        assertTrue(center.undo())
        advanceTimeBy(10_000)
        runCurrent()
        assertEquals(listOf("m1"), sent)
    }

    @Test
    fun `the app going to the background sends the held action`() = runTest {
        val center = center()
        var sent = false
        center.hold(text, listOf("m1")) { sent = true }
        center.flush()
        runCurrent()
        assertTrue(sent)
        assertNull(center.toast.value)
        assertFalse(center.undo())
    }

    @Test
    fun `an action already sent is undone by its opposite`() = runTest {
        val center = center()
        var undone = 0
        center.offer(text) { undone++ }
        assertTrue(center.undo())
        assertFalse(center.undo())
        assertEquals(1, undone)
    }

    @Test
    fun `closing a toast sends its held action, a stale close does nothing`() = runTest {
        val center = center()
        var sent = 0
        center.hold(text, listOf("m1")) { sent++ }
        val first = center.toast.value!!.id
        center.dismiss(first + 1)
        runCurrent()
        assertEquals(0, sent)
        center.dismiss(first)
        runCurrent()
        assertEquals(1, sent)
    }

    @Test
    fun `an information toast offers no Annuler`() = runTest {
        val center = center()
        center.inform(text)
        assertFalse(center.toast.value!!.undoable)
        assertFalse(center.undo())
    }
}
