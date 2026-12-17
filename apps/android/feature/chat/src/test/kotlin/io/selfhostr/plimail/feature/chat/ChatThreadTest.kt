package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset

private val UTC: ZoneId = ZoneOffset.UTC

private fun msg(id: String, seq: Long, author: String?, name: String, at: String, text: String = "t$id", webhook: Boolean = false) =
    ChatMessage(
        id = id, seq = seq.toString(), conversationId = TEAM, authorId = author, authorName = name, webhook = webhook,
        webhookId = if (webhook) "wh" else null, text = text, createdAt = at,
    )

class ChatThreadTest {
    private val t = "2026-12-17T09:%02d:00Z"
    private fun at(minute: Int) = t.format(minute)

    private fun bubbles(items: List<ThreadItem>) = items.filterIsInstance<ThreadItem.Bubble>()

    @Test
    fun `consecutive messages of one author close in time are one run`() {
        val items = buildThread(
            listOf(msg("1", 1, LEA, "Léa", at(0)), msg("2", 2, LEA, "Léa", at(1)), msg("3", 3, LEA, "Léa", at(2))),
            myId = ME, zone = UTC, showNames = true,
        )
        val b = bubbles(items)
        assertEquals(listOf(false, true, true), b.map { it.joinsPrevious })
        assertEquals(listOf(true, true, false), b.map { it.joinsNext })
        // The name above the first bubble only, the time under the last only.
        assertEquals(listOf(true, false, false), b.map { it.showAuthor })
        assertEquals(listOf(false, false, true), b.map { it.showTime })
        assertEquals(LocalTime.of(9, 2), b.last().time)
    }

    @Test
    fun `another author, or a pause of more than five minutes, starts a new run`() {
        val items = buildThread(
            listOf(
                msg("1", 1, LEA, "Léa", at(0)),
                msg("2", 2, OMAR, "Omar", at(1)),
                msg("3", 3, OMAR, "Omar", at(6)),
                msg("4", 4, OMAR, "Omar", at(12)),
            ),
            myId = ME, zone = UTC, showNames = true,
        )
        val b = bubbles(items)
        // 2 and 3 are five minutes apart (joined); 4 is six minutes after 3 (not joined).
        assertEquals(listOf(false, false, true, false), b.map { it.joinsPrevious })
        assertEquals(listOf(true, true, false, true), b.map { it.showAuthor })
    }

    @Test
    fun `a new day starts a run and gets a separator`() {
        val items = buildThread(
            listOf(msg("1", 1, LEA, "Léa", "2026-12-16T23:58:00Z"), msg("2", 2, LEA, "Léa", "2026-12-17T00:01:00Z")),
            myId = ME, zone = UTC, showNames = true,
        )
        assertEquals(
            listOf(ThreadItem.Day(LocalDate.of(2026, 12, 16)), ThreadItem.Day(LocalDate.of(2026, 12, 17))),
            items.filterIsInstance<ThreadItem.Day>(),
        )
        assertFalse(bubbles(items)[1].joinsPrevious)
    }

    @Test
    fun `the user's own messages are marked, and carry no name`() {
        val b = bubbles(buildThread(listOf(msg("1", 1, ME, "Noé", at(0))), myId = ME, zone = UTC, showNames = true))
        assertTrue(b.single().mine)
        assertFalse(b.single().showAuthor)
    }

    @Test
    fun `a direct message shows no names`() {
        val b = bubbles(buildThread(listOf(msg("1", 1, LEA, "Léa", at(0))), myId = ME, zone = UTC, showNames = false))
        assertFalse(b.single().showAuthor)
    }

    @Test
    fun `webhook messages group by their webhook, and unknown authors by name`() {
        val b = bubbles(
            buildThread(
                listOf(
                    msg("1", 1, null, "Monitoring", at(0), webhook = true),
                    msg("2", 2, null, "Monitoring", at(1), webhook = true),
                    msg("3", 3, null, "Ancien membre", at(2)),
                ),
                myId = ME, zone = UTC, showNames = true,
            ),
        )
        assertEquals(listOf(false, true, false), b.map { it.joinsPrevious })
    }

    @Test
    fun `messages are ordered by seq as numbers, whatever the order given`() {
        val ids = bubbles(buildThread(listOf(msg("b", 10, LEA, "Léa", at(1)), msg("a", 9, LEA, "Léa", at(0))), ME, UTC, true)).map { it.message.id }
        assertEquals(listOf("a", "b"), ids)
    }

    @Test
    fun `merging keeps one copy per id and the newer one wins`() {
        val old = listOf(msg("1", 1, LEA, "Léa", at(0), text = "avant"), msg("2", 2, LEA, "Léa", at(1)))
        val merged = mergeMessages(old, listOf(msg("2", 2, LEA, "Léa", at(1), text = "après"), msg("3", 3, LEA, "Léa", at(2))))
        assertEquals(listOf("1", "2", "3"), merged.map { it.id })
        assertEquals("après", merged[1].text)
    }

    @Test
    fun `the preview is the first line, with the author in a team`() {
        val m = msg("1", 1, LEA, "Léa", at(0), text = "\nSalut\nla suite")
        assertEquals("Léa : Salut", previewOf(m, ME, withAuthor = true, you = "Vous"))
        assertEquals("Salut", previewOf(m, ME, withAuthor = false, you = "Vous"))
        assertEquals("Vous : Salut", previewOf(m.copy(authorId = ME), ME, withAuthor = false, you = "Vous"))
        assertEquals("Vous : Salut", previewOf(m.copy(authorId = ME), ME, withAuthor = true, you = "Vous"))
    }

    @Test
    fun `the time of the list reads like the mail list`() {
        val today = LocalDate.of(2026, 12, 17)
        assertEquals(WhenLabel.Clock(LocalTime.of(9, 30)), whenLabel("2026-12-17T09:30:00Z", today, UTC))
        assertEquals(WhenLabel.Yesterday, whenLabel("2026-12-16T22:00:00Z", today, UTC))
        assertEquals(WhenLabel.Day("Lun."), whenLabel("2026-12-14T08:00:00Z", today, UTC))
        assertEquals(WhenLabel.Day("12 nov."), whenLabel("2026-11-12T08:00:00Z", today, UTC))
        assertNull(whenLabel("pas une date", today, UTC))
    }
}
