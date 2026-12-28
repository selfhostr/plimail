package io.selfhostr.plimail.feature.compose

import io.selfhostr.plimail.api.models.HeldSendStatus
import io.selfhostr.plimail.api.models.HeldSendStatusName
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

@OptIn(ExperimentalCoroutinesApi::class)
class HeldSendTest {
    private fun status(name: HeldSendStatusName, awaiting: Boolean? = null, error: String? = null) =
        HeldSendStatus(status = name, awaitingServer = awaiting, error = error)

    @Test
    fun `a send whose mail server takes its time is said at 20 s and at a minute, then no more`() {
        assertEquals(0, waitingLevel(19_000, 0))
        assertEquals(1, waitingLevel(20_000, 0))
        assertEquals(1, waitingLevel(40_000, 1))
        assertEquals(2, waitingLevel(60_000, 1))
        // Never lower, and a long wait that was first seen late says the last one only.
        assertEquals(2, waitingLevel(10_000, 2))
        assertEquals(2, waitingLevel(600_000, 0))
    }

    @Test
    fun `the questions come less and less often`() {
        assertEquals(listOf(2_000L, 2_000L, 5_000L, 5_000L, 15_000L), listOf(0L, 59_000L, 61_000L, 299_000L, 301_000L).map { pollDelayMs(it, 2_000) })
    }

    @Test
    fun `it asks for 30 minutes while the server says it checks, and says it twice`() = runTest {
        var asked = 0
        val said = mutableListOf<Int>()
        val end = followHeldSend(
            status = { asked++; status(HeldSendStatusName.SENDING, awaiting = true) },
            pendingId = "p", fromMs = 0, baseMs = 2_000, forMs = POLL_FOR_MS, onWaiting = { said += it },
        )
        assertEquals(HeldEnd.Unknown, end)
        assertEquals(listOf(1, 2), said)
        // Not every 2 s for half an hour: about 30 + 48 + 100 questions.
        assertTrue(asked in 100..200, "asked $asked times")
        assertTrue(currentTime >= POLL_FOR_MS)
    }

    @Test
    fun `a sending that does not say it waits for the server is not said to`() = runTest {
        var n = 0
        val said = mutableListOf<Int>()
        val end = followHeldSend(
            status = { if (++n < 40) status(HeldSendStatusName.SENDING) else status(HeldSendStatusName.SENT) },
            pendingId = "p", fromMs = 0, baseMs = 2_000, forMs = POLL_FOR_MS, onWaiting = { said += it },
        )
        assertEquals(HeldEnd.Sent, end)
        assertTrue(said.isEmpty())
    }

    @Test
    fun `a question that fails is asked again, and each final status ends it`() = runTest {
        var n = 0
        val end = followHeldSend(
            status = { if (++n < 3) throw java.io.IOException("down") else status(HeldSendStatusName.FAILED, error = "Mailbox unavailable") },
            pendingId = "p", fromMs = 0, baseMs = 2_000, forMs = POLL_FOR_MS, onWaiting = {},
        )
        assertEquals(HeldEnd.Failed("Mailbox unavailable"), end)
        assertEquals(HeldEnd.Failed(null), followHeldSend({ status(HeldSendStatusName.LOST) }, "p", 0, 2_000, POLL_FOR_MS) {})
        assertEquals(HeldEnd.Unknown, followHeldSend({ status(HeldSendStatusName.UNKNOWN) }, "p", 0, 2_000, POLL_FOR_MS) {})
        assertEquals(HeldEnd.Cancelled, followHeldSend({ status(HeldSendStatusName.CANCELLED) }, "p", 0, 2_000, POLL_FOR_MS) {})
    }

    @Test
    fun `a send handed over after its screen closed tells how it ended, once, at the next opening when nobody looks`() = runTest {
        val undo = UndoCenter(backgroundScope, 6_000)
        var looking = false
        undo.visible = { looking }
        var n = 0
        val watcher = SendWatcher(
            status = { if (++n < 20) status(HeldSendStatusName.SENDING, awaiting = true) else status(HeldSendStatusName.SENT) },
            undo = undo, scope = backgroundScope, baseMs = 2_000, forMs = POLL_FOR_MS,
        )
        watcher.watch("p", "Devis 2027")
        watcher.watch("p", "Devis 2027")
        advanceTimeBy(10 * 60_000)
        runCurrent()
        assertNull(undo.toast.value)
        looking = true
        undo.tellMissed()
        assertEquals(R.string.compose_sent, undo.toast.value!!.text.res)
        assertEquals("Devis 2027", undo.toast.value!!.text.subject)
    }

    @Test
    fun `a send that failed or may have gone out is told with its subject`() = runTest {
        val undo = UndoCenter(backgroundScope, 6_000)
        val failing = SendWatcher({ status(HeldSendStatusName.FAILED, error = "x") }, undo, backgroundScope, 2_000, POLL_FOR_MS)
        failing.watch("a", "Facture")
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(R.string.compose_error_send, undo.toast.value!!.text.res)
        assertEquals("Facture", undo.toast.value!!.text.subject)
        val unknown = SendWatcher({ status(HeldSendStatusName.UNKNOWN) }, undo, backgroundScope, 2_000, POLL_FOR_MS)
        unknown.watch("b", "Offre")
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(R.string.compose_error_unknown, undo.toast.value!!.text.res)
        assertEquals("Offre", undo.toast.value!!.text.subject)
    }

    private class MemoryStore : HeldSendStore {
        val entries = mutableListOf<HeldEntry>()
        override fun all() = entries.toList()
        override fun put(entry: HeldEntry) { entries.removeAll { it.pendingId == entry.pendingId }; entries += entry }
        override fun remove(pendingId: String) { entries.removeAll { it.pendingId == pendingId } }
        override fun clear() = entries.clear()
    }

    private val draft = DraftRef(41, "Drafts", "acc")

    @Test
    fun `a failed send is told with Rouvrir, and the way back is kept until the person was told`() = runTest {
        val undo = UndoCenter(backgroundScope, 6_000)
        var looking = false
        undo.visible = { looking }
        val store = MemoryStore()
        val watcher = SendWatcher({ status(HeldSendStatusName.FAILED, error = "x") }, undo, backgroundScope, 2_000, POLL_FOR_MS, store)
        val opened = mutableListOf<HeldReopen>()
        val job = backgroundScope.launch { watcher.reopens.collect { opened += it } }
        runCurrent()
        watcher.watch("a", "Facture", draft = draft, options = ReopenOptions(highPriority = true, readReceipt = true))
        // Held on the phone from the start, with the two options the saved copy cannot tell: a process killed now still finds it.
        assertEquals(listOf(HeldEntry(HeldEntry.Kind.Held, "a", draft, ReopenOptions(true, true))), store.entries)
        advanceTimeBy(5_000)
        runCurrent()
        // Ended, nobody looking: still kept, as failed.
        assertEquals(listOf(HeldEntry(HeldEntry.Kind.Failed, "a", draft, ReopenOptions(true, true))), store.entries)
        assertNull(undo.toast.value)
        looking = true
        undo.tellMissed()
        val toast = undo.toast.value!!
        assertEquals(R.string.compose_error_send, toast.text.res)
        assertEquals(R.string.compose_reopen, toast.action!!.label)
        assertTrue(store.entries.isEmpty())
        toast.action!!.run()
        runCurrent()
        assertEquals(listOf(HeldReopen(draft, ReopenOptions(highPriority = true, readReceipt = true))), opened)
        job.cancel()
    }

    @Test
    fun `a maybe-sent message says to look in Envoyes, and can be reopened`() = runTest {
        val undo = UndoCenter(backgroundScope, 6_000)
        val store = MemoryStore()
        val watcher = SendWatcher({ status(HeldSendStatusName.UNKNOWN) }, undo, backgroundScope, 2_000, POLL_FOR_MS, store)
        watcher.watch("b", "Offre", draft = draft)
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(R.string.compose_error_unknown, undo.toast.value!!.text.res)
        assertEquals(R.string.compose_reopen, undo.toast.value!!.action!!.label)
    }

    @Test
    fun `a send that may have gone comes back with its key, one that surely did not without`() = runTest {
        for ((answer, key) in listOf(status(HeldSendStatusName.UNKNOWN) to "k", status(HeldSendStatusName.FAILED, error = "x") to null)) {
            val undo = UndoCenter(backgroundScope, 6_000)
            val store = MemoryStore()
            val watcher = SendWatcher({ answer }, undo, backgroundScope, 2_000, POLL_FOR_MS, store)
            val opened = mutableListOf<HeldReopen>()
            val job = backgroundScope.launch { watcher.reopens.collect { opened += it } }
            runCurrent()
            watcher.watch("b", "Offre", draft = draft, options = ReopenOptions(sendKey = "k"))
            advanceTimeBy(5_000)
            runCurrent()
            undo.toast.value!!.action!!.run()
            runCurrent()
            assertEquals(key, opened.single().options.sendKey)
            job.cancel()
        }
    }

    @Test
    fun `after the process ended, the sends found on the phone are asked about again, and the ended ones told`() = runTest {
        val undo = UndoCenter(backgroundScope, 6_000)
        val store = MemoryStore()
        store.put(HeldEntry(HeldEntry.Kind.Held, "h", draft))
        val asked = mutableListOf<String>()
        val watcher = SendWatcher({ asked += it; status(HeldSendStatusName.FAILED) }, undo, backgroundScope, 2_000, POLL_FOR_MS, store)
        watcher.resume()
        advanceTimeBy(5_000)
        runCurrent()
        assertEquals(listOf("h"), asked)
        assertEquals(R.string.compose_error_send, undo.toast.value!!.text.res)
        assertTrue(store.entries.isEmpty())
        // An ended one that was never told, found again.
        undo.dismiss(undo.toast.value!!.id)
        store.put(HeldEntry(HeldEntry.Kind.Unknown, "u", DraftRef(5, "Drafts", "acc")))
        watcher.resume()
        watcher.resume()
        assertEquals(R.string.compose_error_unknown, undo.toast.value!!.text.res)
    }

    @Test
    fun `a send that went well leaves nothing on the phone, and forgetting the person erases it`() = runTest {
        val undo = UndoCenter(backgroundScope, 6_000)
        val store = MemoryStore()
        val ok = SendWatcher({ status(HeldSendStatusName.SENT) }, undo, backgroundScope, 2_000, POLL_FOR_MS, store)
        ok.watch("a", "Facture", draft = draft)
        advanceTimeBy(5_000)
        runCurrent()
        assertTrue(store.entries.isEmpty())
        store.put(HeldEntry(HeldEntry.Kind.Failed, "z", draft))
        ok.forget()
        assertTrue(store.entries.isEmpty())
    }

    @Test
    fun `a send that went quietly says nothing, and forgetting the person stops the questions`() = runTest {
        val undo = UndoCenter(backgroundScope, 6_000)
        val quiet = SendWatcher({ status(HeldSendStatusName.SENT) }, undo, backgroundScope, 2_000, POLL_FOR_MS)
        quiet.watch("a", "Facture")
        advanceTimeBy(5_000)
        runCurrent()
        assertNull(undo.toast.value)
        var asked = 0
        val gone = SendWatcher({ asked++; status(HeldSendStatusName.SENDING) }, undo, backgroundScope, 2_000, POLL_FOR_MS)
        gone.watch("b", "Secret")
        advanceTimeBy(3_000)
        runCurrent()
        val before = asked
        gone.forget()
        advanceTimeBy(10 * 60_000)
        runCurrent()
        assertEquals(before, asked)
        assertNull(undo.toast.value)
    }
}
