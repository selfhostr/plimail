package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.time.ZoneId

class PostsRulesTest {
    private fun post(
        id: String,
        at: String = "2026-12-23T10:00:00Z",
        heading: String? = null,
        title: String? = null,
        excerpt: String = "",
        preview: String? = null,
        status: String? = null,
        author: String = "Léa",
        deleted: Boolean = false,
        replies: Int = 0,
    ) = ChatPostSummary(
        id = id, title = title, authorId = LEA, authorName = author, createdAt = at, lastActivityAt = at, replyCount = replies,
        excerpt = excerpt, deleted = deleted, heading = heading, preview = preview, status = status,
    )

    @Test
    fun `a name without an emoji or a state has no mark and no room for one`() {
        val named = postMark("Plan de la semaine", null)
        assertNull(named.mark)
        assertEquals("Plan de la semaine", named.title)
        // A digit or a hash opens no mark either.
        assertNull(postMark("2026 budget", null).mark)
        assertNull(postMark("#général", null).mark)
    }

    @Test
    fun `a name that starts with an emoji shows that emoji and drops it from the title`() {
        val named = postMark("🚀 Mise en production", null)
        assertEquals(PostMark.Emoji("🚀"), named.mark)
        assertEquals("Mise en production", named.title)
        // A flag, a skin tone and a joined family are one character each.
        val flag = "\uD83C\uDDE8\uD83C\uDDED"
        val thumb = "\uD83D\uDC4D\uD83C\uDFFD"
        val family = "\uD83D\uDC68\u200D\uD83D\uDC69\u200D\uD83D\uDC67"
        assertEquals(PostMark.Emoji(flag), postMark("$flag Suisse", null).mark)
        assertEquals(PostMark.Emoji(thumb), postMark("$thumb ok", null).mark)
        assertEquals(PostMark.Emoji(family), postMark("$family famille", null).mark)
        // A text emoji made presentational by its selector.
        assertEquals(PostMark.Emoji("❤️"), postMark("❤️ merci", null).mark)
    }

    @Test
    fun `a coloured circle reads as a state, said by the text`() {
        assertEquals(PostMark.Dot("bad", fromEmoji = true), postMark("🔴 Disque plein", null).mark)
        assertEquals(PostMark.Dot("warn", fromEmoji = true), postMark("🟠 Lent", null).mark)
        assertEquals(PostMark.Dot("warn", fromEmoji = true), postMark("🟡 Lent", null).mark)
        assertEquals(PostMark.Dot("ok", fromEmoji = true), postMark("🟢 Tout va bien", null).mark)
    }

    @Test
    fun `a webhook's state wins over an emoji, which still leaves the title`() {
        val named = postMark("🚀 Déploiement", "ok")
        assertEquals(PostMark.Dot("ok", fromEmoji = false), named.mark)
        assertEquals("Déploiement", named.title)
        assertEquals(PostMark.Dot("bad", fromEmoji = false), postMark("Sauvegarde", "bad").mark)
    }

    @Test
    fun `a title made of an emoji only stays as it is`() {
        val named = postMark("🚀", null)
        assertNull(named.mark)
        assertEquals("🚀", named.title)
        assertEquals(PostMark.Dot("ok", fromEmoji = false), postMark("🚀", "ok").mark)
    }

    @Test
    fun `a post is named by the heading, then the title, then the start of its text`() {
        assertEquals("H", post("1", heading = "H", title = "T", excerpt = "E").name())
        assertEquals("T", post("1", title = "T", excerpt = "E").name())
        assertEquals("E", post("1", excerpt = "E").name())
        // The start of the text is Markdown as written: the row shows words, not marks.
        assertEquals("Déploiement terminé", post("1", excerpt = "**Déploiement** terminé").name())
        // A heading or a title is plain already, and is shown as it came.
        assertEquals("# 3 erreurs", post("1", heading = "# 3 erreurs").name())
        assertEquals("T", post("1", heading = " ", title = "T").name())
        assertNull(post("1").name())
    }

    @Test
    fun `the grey line says who wrote it, then what follows, and nothing for a deleted post`() {
        assertEquals("Léa : la suite", post("1", preview = "la suite").previewLine())
        assertEquals("Léa : 12 fichiers, voir le rapport", post("1", preview = "**12** fichiers, voir [le rapport](https://exemple.com/r)").previewLine())
        assertEquals("Léa", post("1", preview = "").previewLine())
        assertEquals("Léa", post("1", preview = null).previewLine())
        assertEquals("", post("1", preview = "x", deleted = true).previewLine())
    }

    @Test
    fun `posts are grouped by the day of their last activity, in the order they come`() {
        val zone = ZoneId.of("Europe/Zurich")
        val groups = groupPostsByDay(
            listOf(
                post("a", "2026-12-23T23:30:00Z"),
                post("b", "2026-12-23T08:00:00Z"),
                post("c", "2026-12-22T09:00:00Z"),
            ),
            zone,
        )
        // 23:30 UTC is already the 24th in Zurich.
        assertEquals(listOf(24, 23, 22), groups.map { it.first.dayOfMonth })
        assertEquals(listOf("a"), groups[0].second.map { it.id })
        assertEquals(listOf("b"), groups[1].second.map { it.id })
    }

    @Test
    fun `a fresh first page replaces the old one, drops what the server stopped listing, and keeps the older pages`() {
        val old = listOf(post("a", "2026-12-23T12:00:00Z"), post("b", "2026-12-23T12:30:00Z"), post("z", "2026-12-20T09:00:00Z"))
        val fresh = listOf(post("c", "2026-12-23T13:00:00Z"), post("a", "2026-12-23T12:00:00Z", replies = 2))
        // The page says more exist: "b" (inside the fresh range, no longer listed) goes, "z" (beyond it) stays.
        val merged = mergePosts(old, fresh, freshHasMore = true)
        assertEquals(listOf("c", "a", "z"), merged.map { it.id })
        assertEquals(2, merged[1].replyCount)
        // All of it in one page: nothing older to keep.
        assertEquals(listOf("c", "a"), mergePosts(old, fresh, freshHasMore = false).map { it.id })
    }

    @Test
    fun `an older page goes under the list, one entry per id`() {
        val merged = appendPosts(listOf(post("a"), post("b")), listOf(post("b"), post("c")))
        assertEquals(listOf("a", "b", "c"), merged.map { it.id })
    }

    @Test
    fun `publishing needs a title and a text or a file, and says which is missing`() {
        assertEquals(PublishProblem.TitleRequired, publishProblem("  ", "texte", false))
        assertEquals(PublishProblem.BodyRequired, publishProblem("Titre", "  ", false))
        assertNull(publishProblem("Titre", "  ", true))
        assertNull(publishProblem("Titre", "texte", false))
        assertEquals(PublishProblem.TitleTooLong, publishProblem("x".repeat(201), "texte", false))
        assertNull(publishProblem("x".repeat(200), "texte", false))
    }

    @Test
    fun `the open post leaves out its first line when that is the heading, and the blank line after it`() {
        assertEquals("Le corps", postBody("Titre\n\nLe corps", 5))
        assertEquals("Le corps", postBody("Titre\nLe corps", 5))
        assertEquals("Titre\n\nLe corps", postBody("Titre\n\nLe corps", 0))
        assertEquals("", postBody("Titre", 5))
        assertEquals("suite", postBody("Titre   \n  \nsuite", 5))
    }

    @Test
    fun `a row's delete tool follows the rights of the app`() {
        val team = ChatConversation(id = "c1", kind = "team", name = "t", createdBy = LEA, posts = true)
        val mine = post("p").copy(authorId = ME)
        val hook = post("h").copy(authorId = null, webhookId = "w1")
        fun prompt(p: ChatPostSummary, user: String = ME, admin: Boolean = false, mineHooks: Set<String> = emptySet()) =
            ChatDeleteRights.promptForRow(p, team, null, user, admin, mineHooks)
        assertEquals(ChatDeletePrompt.Post, prompt(mine))
        assertNull(prompt(post("o")))
        assertEquals(ChatDeletePrompt.PostWithReplies(3), prompt(post("o", replies = 3), admin = true))
        assertEquals(ChatDeletePrompt.PostWithReplies(0), prompt(post("o"), user = LEA))
        assertEquals(ChatDeletePrompt.Post, prompt(hook, mineHooks = setOf("w1")))
        assertNull(prompt(hook))
        assertNull(prompt(mine.copy(deleted = true)))
    }
}

class PresenceDotTest {
    @org.junit.jupiter.api.Test
    fun `an offline person has no dot, the others keep theirs`() {
        org.junit.jupiter.api.Assertions.assertFalse(ChatStatus.Offline.showsDot)
        listOf(ChatStatus.Online, ChatStatus.Away, ChatStatus.Dnd).forEach { org.junit.jupiter.api.Assertions.assertTrue(it.showsDot) }
    }
}
