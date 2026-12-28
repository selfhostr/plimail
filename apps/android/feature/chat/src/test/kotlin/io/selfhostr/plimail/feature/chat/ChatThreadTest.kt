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
    fun `the line « Nouveaux messages » stands right above the first new message`() {
        val list = listOf(msg("1", 1, LEA, "Léa", at(0)), msg("2", 2, LEA, "Léa", at(1)), msg("3", 3, LEA, "Léa", at(2)))
        val items = buildThread(list, myId = ME, zone = UTC, showNames = true, newFrom = "2")
        val i = items.indexOf(ThreadItem.NewLine)
        assertEquals("2", (items[i + 1] as ThreadItem.Bubble).message.id)
        assertEquals("1", (items[i - 1] as ThreadItem.Bubble).message.id)
        assertEquals(0, buildThread(list, myId = ME, zone = UTC, showNames = true).count { it == ThreadItem.NewLine })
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
    fun `the preview is the server's excerpt, with the author in a team`() {
        val last = ChatLastMessage("5", LEA, "Léa", "\nSalut\nla suite", "2026-12-17T09:30:00Z")
        assertEquals("Léa : Salut", previewOf(last, ME, withAuthor = true, you = "Vous"))
        assertEquals("Salut", previewOf(last, ME, withAuthor = false, you = "Vous"))
        assertEquals("Vous : Salut", previewOf(last.copy(authorId = ME), ME, withAuthor = false, you = "Vous"))
        assertEquals("Vous : Salut", previewOf(last.copy(authorId = ME), ME, withAuthor = true, you = "Vous"))
        // A webhook has no author id: its name leads.
        assertEquals("Alertes : 📎 log.txt", previewOf(last.copy(authorId = null, authorName = "Alertes", excerpt = "📎 log.txt"), ME, true, "Vous"))
    }

    @Test
    fun `a reaction added or removed moves the count like the server does`() {
        val none = emptyList<ChatReaction>()
        val one = applyReaction(none, "👍", on = true)
        assertEquals(listOf(ChatReaction("👍", 1, true)), one)
        // Already there: nothing changes, twice in a row either way.
        assertEquals(one, applyReaction(one, "👍", on = true))
        assertEquals(none, applyReaction(one, "👍", on = false))
        assertEquals(none, applyReaction(none, "👍", on = false))
        val others = listOf(ChatReaction("👍", 2, false), ChatReaction("❤️", 1, true))
        assertEquals(listOf(ChatReaction("👍", 3, true), ChatReaction("❤️", 1, true)), applyReaction(others, "👍", on = true))
        assertEquals(listOf(ChatReaction("👍", 2, false)), applyReaction(others, "❤️", on = false))
        // Someone else's emoji is not the user's to take off.
        assertEquals(others, applyReaction(others, "👍", on = false))
        assertEquals(others + ChatReaction("🎉", 1, true), applyReaction(others, "🎉", on = true))
    }

    @Test
    fun `sizes read like the mail's attachments, the upload header is encoded and kept short`() {
        assertEquals("12 o", sizeText(12))
        assertEquals("340 Ko", sizeText(340_000))
        assertEquals("1,2 Mo", sizeText(1_234_000))
        assertEquals("a%20b%C3%A9.pdf", ChatRepository.headerName("a bé.pdf"))
        assertEquals("fichier", ChatRepository.headerName("///"))
        val long = ChatRepository.headerName("x".repeat(300) + ".pdf")
        assertEquals(200, java.net.URLDecoder.decode(long, "UTF-8").length)
        assertTrue(long.endsWith(".pdf"))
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
