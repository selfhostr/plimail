package io.selfhostr.plimail.feature.chat

import kotlinx.serialization.json.Json
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The pure side of replies: the older quote, what a reply shows, and the original's new state. */
class ChatRepliesTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

    private fun msg(id: String, seq: Long, author: String, name: String, text: String, reply: String? = null) =
        json.decodeFromString<ChatMessage>(message(id, seq, author, name, text, reply = reply))

    private fun to(id: String, excerpt: String = "Pause café ?", deleted: Boolean = false, attachment: String? = null) =
        """{"id":"$id","seq":"4","authorId":"$LEA","authorName":"Léa","botId":null,"excerpt":"$excerpt","attachment":${attachment?.let { "\"$it\"" } ?: "null"},"deleted":$deleted}"""

    @Test
    fun `the quote the older apps write is read and the text given back whole`() {
        val text = "> Théo: Pause café ?\n\nOui, 15 h.\n\nÀ tout de suite"
        val q = ChatReplies.splitLegacyQuote(text)!!
        assertEquals("Théo", q.authorName)
        assertEquals("Pause café ?", q.excerpt)
        assertEquals("Oui, 15 h.\n\nÀ tout de suite", q.text)
        assertEquals(text, q.prefix + q.text)
        assertEquals("", ChatReplies.splitLegacyQuote("> Théo: \n\nMerci")!!.excerpt)
        assertEquals("heure: 15 h", ChatReplies.splitLegacyQuote("> Théo: heure: 15 h\n\nok")!!.excerpt)
    }

    @Test
    fun `any other text is left alone`() {
        for (text in listOf("Pause café ?", "> une citation\n\nd’un livre", "> Théo: sans ligne vide\nensuite", "> Théo: rien après", "Avant\n> Théo: Pause café ?\n\nOui", ">Théo: collé\n\nOui", "")) {
            assertNull(ChatReplies.splitLegacyQuote(text), text)
        }
    }

    @Test
    fun `a quote is found among the messages by author and first line, cut as it was`() {
        val quote = LegacyQuote("Léa", "Pause café ?", "", "")
        assertTrue(ChatReplies.isLegacyQuoteOf(quote, msg("m1", 1, LEA, "Léa", "\\nPause café ?\\nà 15 h")))
        assertFalse(ChatReplies.isLegacyQuoteOf(quote, msg("m1", 1, OMAR, "Omar", "Pause café ?")))
        assertFalse(ChatReplies.isLegacyQuoteOf(quote, msg("m1", 1, LEA, "Léa", "Pause")))
        val long = "x".repeat(200)
        assertTrue(ChatReplies.isLegacyQuoteOf(LegacyQuote("Léa", "x".repeat(120) + "…", "", ""), msg("m1", 1, LEA, "Léa", long)))
    }

    @Test
    fun `a reply shows what the server says, an older quote what it finds, a deleted message nothing`() {
        val original = msg("m4", 4, LEA, "Léa", "Pause café ?")
        val withReply = msg("m5", 5, ME, "Noé", "Oui", reply = to("m4"))
        assertEquals("Pause café ?", ChatReplies.repliedTo(withReply, listOf(original, withReply), emptyList(), true)!!.excerpt)
        assertEquals("4", ChatReplies.repliedTo(withReply, listOf(original, withReply), emptyList(), true)!!.seq)

        val quoted = msg("m6", 6, ME, "Noé", "> Léa: Pause café ?\\n\\nOui")
        val found = ChatReplies.repliedTo(quoted, listOf(original, quoted), emptyList(), true)!!
        assertEquals("4", found.seq)
        // Not among the messages at hand: as written, without a way to the original.
        val lost = ChatReplies.repliedTo(quoted, listOf(quoted), emptyList(), true)!!
        assertNull(lost.seq)
        assertEquals("Léa", lost.authorName)
        assertEquals("Pause café ?", lost.excerpt)
        // In a posts channel `>` is Markdown.
        assertNull(ChatReplies.repliedTo(quoted, listOf(original, quoted), emptyList(), false))
        // A message of a webhook or a bot never carries an older quote.
        assertNull(ChatReplies.legacyQuoteIn(msg("m7", 7, ME, "Noé", "ordinaire")))
        assertNull(ChatReplies.repliedTo(msg("m8", 8, ME, "Noé", "ordinaire", reply = "null"), listOf(original), emptyList(), true))
    }

    @Test
    fun `what the bar above the field shows of a message`() {
        assertEquals("Pause café ?", ChatReplies.shownAsOriginal(msg("m4", 4, LEA, "Léa", "Pause  café\\n ?")).excerpt)
        val noText = json.decodeFromString<ChatMessage>(message("m4", 4, LEA, "Léa", "", attachments = listOf(attachment("a1", "plan.pdf", "application/pdf", inline = false))))
        val shown = ChatReplies.shownAsOriginal(noText)
        assertEquals("", shown.excerpt)
        assertEquals("file", shown.attachment)
        val gif = json.decodeFromString<ChatMessage>(message("m4", 4, LEA, "Léa", "https://g/x.gif", gifs = """[{"url":"https://g/x.gif","src":"/s"}]"""))
        assertEquals("GIF", ChatReplies.shownAsOriginal(gif).excerpt)
        val gone = json.decodeFromString<ChatMessage>(message("m4", 4, LEA, "Léa", "", deletedAt = "2026-12-23T10:00:00.000Z"))
        assertTrue(ChatReplies.shownAsOriginal(gone).deleted)
        assertEquals("", ChatReplies.shownAsOriginal(gone).excerpt)
        assertEquals(141, ChatReplies.shownAsOriginal(msg("m4", 4, LEA, "Léa", "y".repeat(300))).excerpt.length)
    }

    @Test
    fun `the start of the original loses its Markdown signs, as the web's plainText does`() {
        val m = msg("m4", 4, LEA, "Léa", "**Réunion** à _15 h_, voir [le plan](https://x.org/p) et `code`")
        assertEquals("Réunion à 15 h, voir le plan et code", ChatReplies.shownAsOriginal(m).excerpt)
        assertEquals("Titre suite", ChatReplies.shownAsOriginal(msg("m5", 5, LEA, "Léa", "# Titre\\n- suite")).excerpt)
        // The quote of an older text: the phone's own words, plain too.
        val quoted = msg("m6", 6, ME, "Noé", "> Léa: **Pause** ~~café~~\\n\\nOui")
        assertEquals("Pause café", ChatReplies.repliedTo(quoted, listOf(quoted), emptyList(), true)!!.excerpt)
        // The server's excerpt of `replyTo` is plain already and is shown as it comes.
        val withReply = msg("m7", 7, ME, "Noé", "Oui", reply = to("m4", excerpt = "a * b * c"))
        assertEquals("a * b * c", ChatReplies.repliedTo(withReply, listOf(withReply), emptyList(), true)!!.excerpt)
    }

    @Test
    fun `an edit or a delete of the original updates the replies at hand and no other message`() {
        val a = msg("m5", 5, ME, "Noé", "Oui", reply = to("m4"))
        val b = msg("m6", 6, ME, "Noé", "Aussi", reply = to("m3", "Autre"))
        val plain = msg("m7", 7, ME, "Noé", "Rien")
        val quote = ChatReplies.parseQuote(to("m4", excerpt = "", deleted = true))!!
        val out = ChatReplies.applyQuote(listOf(a, b, plain), quote)
        assertTrue(out[0].replyTo!!.deleted)
        assertEquals("", out[0].replyTo!!.excerpt)
        assertSame(b, out[1])
        assertSame(plain, out[2])
        // Nothing to change: the same list.
        val same = listOf(b, plain)
        assertSame(same, ChatReplies.applyQuote(same, quote))
        assertNull(ChatReplies.parseQuote("not json"))
    }

    @Test
    fun `replyTo has three states on the wire and the phone tells them apart`() {
        assertFalse(msg("a", 1, LEA, "Léa", "x").repliesKnown)
        val none = msg("b", 2, LEA, "Léa", "x", reply = "null")
        assertTrue(none.repliesKnown)
        assertNull(none.replyTo)
        val set = msg("c", 3, LEA, "Léa", "x", reply = to("m4"))
        assertEquals("m4", set.replyTo!!.id)
        // An object the phone cannot read does not lose the message.
        val odd = msg("d", 4, LEA, "Léa", "x", reply = """{"nope":1}""")
        assertNull(odd.replyTo)
        assertEquals("x", odd.text)
    }

    @Test
    fun `without replies on the server the older quote is what « Répondre » writes`() {
        val m = msg("m4", 4, LEA, "Léa", "\\nPause café ?\\nà 15 h")
        assertEquals("> Léa: Pause café ?\n\n", ChatReplies.legacyQuoteFor(m))
        assertEquals("> Léa: ${"x".repeat(120)}…\n\n", ChatReplies.legacyQuoteFor(msg("m4", 4, LEA, "Léa", "x".repeat(200))))
    }

    @Test
    fun `a reply starts its run in the thread, an ordinary message does not`() {
        val zone = java.time.ZoneId.of("UTC")
        val a = msg("m1", 1, LEA, "Léa", "Un")
        val reply = msg("m2", 2, LEA, "Léa", "Deux", reply = to("m0"))
        val ordinary = msg("m3", 3, LEA, "Léa", "Trois")
        val items = buildThread(listOf(a, reply, ordinary), ME, zone, showNames = true).filterIsInstance<ThreadItem.Bubble>()
        assertFalse(items[1].joinsPrevious)
        assertTrue(items[2].joinsPrevious)
        val quoted = msg("m4", 4, LEA, "Léa", "> Omar: x\\n\\nOui")
        assertTrue(buildThread(listOf(a, quoted), ME, zone, true).filterIsInstance<ThreadItem.Bubble>()[1].joinsPrevious)
        assertFalse(buildThread(listOf(a, quoted), ME, zone, true, legacyQuotes = true).filterIsInstance<ThreadItem.Bubble>()[1].joinsPrevious)
    }
}
