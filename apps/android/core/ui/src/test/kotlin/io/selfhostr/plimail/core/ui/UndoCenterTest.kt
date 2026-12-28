package io.selfhostr.plimail.core.ui

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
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

    @Test
    fun `a server that has not answered after 5 s is said once, and the line goes with the answer`() = runTest {
        val center = center()
        val answer = kotlinx.coroutines.CompletableDeferred<Unit>()
        val job = launch { center.awaiting { answer.await() } }
        advanceTimeBy(4_999)
        runCurrent()
        assertNull(center.toast.value)
        advanceTimeBy(2)
        runCurrent()
        assertEquals(R.string.toast_slow, center.toast.value!!.text.res)
        assertFalse(center.toast.value!!.undoable)
        answer.complete(Unit)
        job.join()
        assertNull(center.toast.value)
    }

    @Test
    fun `after the time to take it back, a silent server is said without five seconds more`() = runTest {
        val center = UndoCenter(this, UndoCenter.UNDO_MS, clock = { testScheduler.currentTime })
        val answer = kotlinx.coroutines.CompletableDeferred<Unit>()
        center.hold(text, listOf("m1")) { answer.await() }
        advanceTimeBy(UndoCenter.UNDO_MS + 1_900)
        runCurrent()
        assertNull(center.toast.value)
        advanceTimeBy(200)
        runCurrent()
        assertEquals(R.string.toast_slow, center.toast.value!!.text.res)
        // Sent at once by another action, right after the tap: the five seconds of the tap.
        answer.complete(Unit)
        runCurrent()
        assertNull(center.toast.value)
        val second = kotlinx.coroutines.CompletableDeferred<Unit>()
        center.hold(text, listOf("m2")) { second.await() }
        advanceTimeBy(1_000)
        center.dismiss(center.toast.value!!.id)
        advanceTimeBy(3_900)
        runCurrent()
        assertNull(center.toast.value)
        advanceTimeBy(200)
        runCurrent()
        assertEquals(R.string.toast_slow, center.toast.value!!.text.res)
        second.complete(Unit)
    }

    @Test
    fun `a quick answer says nothing, and a slow one is not said to somebody who is not looking`() = runTest {
        val center = center()
        center.awaiting { delay(4_000) }
        advanceTimeBy(10_000)
        runCurrent()
        assertNull(center.toast.value)
        center.visible = { false }
        center.awaiting { delay(8_000) }
        assertNull(center.toast.value)
    }

    @Test
    fun `a slow line never takes the place of an action that can still be taken back`() = runTest {
        val center = center()
        center.hold(text, listOf("m1")) { }
        val id = center.toast.value!!.id
        val job = launch { center.awaiting { delay(5_500) } }
        advanceTimeBy(5_200)
        runCurrent()
        assertEquals(id, center.toast.value!!.id)
        assertTrue(center.toast.value!!.undoable)
        job.join()
    }

    @Test
    fun `a refusal met away is told once at the next opening, with its subject`() = runTest {
        val center = center()
        var looking = false
        center.visible = { looking }
        center.tellLater(ToastText(res = 7, subject = "Devis"))
        assertNull(center.toast.value)
        // Not told to nobody: still away.
        center.tellMissed()
        assertNull(center.toast.value)
        looking = true
        center.tellMissed()
        assertEquals(ToastText(res = 7, subject = "Devis"), center.toast.value!!.text)
        center.dismiss(center.toast.value!!.id)
        center.tellMissed()
        assertNull(center.toast.value)
    }

    @Test
    fun `several refusals met away are told in one line`() = runTest {
        val center = center()
        center.visible = { false }
        center.tellLater(ToastText(res = 7, subject = "A"))
        center.tellLater(ToastText(res = 8, subject = "B"))
        center.visible = { true }
        center.tellMissed()
        assertEquals(2, center.toast.value!!.text.count)
    }

    @Test
    fun `a refusal while the person looks is told at once, and signing out forgets what waited`() = runTest {
        val center = center()
        center.tellLater(ToastText(res = 7))
        assertEquals(7, center.toast.value!!.text.res)
        center.visible = { false }
        center.tellLater(ToastText(res = 9, subject = "Secret"))
        center.forget()
        center.visible = { true }
        center.tellMissed()
        assertNull(center.toast.value)
    }

    @Test
    fun `a subject is quoted on one short line`() {
        assertNull(null.forToast())
        assertNull("  ".forToast())
        assertEquals("Un objet sur deux lignes", "Un objet\n  sur   deux lignes".forToast())
        assertEquals(60, ("x".repeat(100)).forToast()!!.length)
    }
}
