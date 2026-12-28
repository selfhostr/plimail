package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ChatEditRightsTest {
    private fun may(
        author: String? = "u1", webhook: Boolean = false, parent: String? = null, viewer: String = "u1",
        admin: Boolean = false, external: Boolean = false, posts: Boolean = false,
    ) = ChatEditRights.mayEdit(author, webhook, parent, viewer, admin, external, posts)

    @Test
    fun `the author edits their own message anywhere, an external person too`() {
        assertTrue(may())
        assertTrue(may(posts = true))
        assertTrue(may(external = true, posts = true))
        assertTrue(may(parent = "p1", posts = true))
        assertTrue(may(author = "U1", viewer = "u1"))
    }

    @Test
    fun `in an ordinary channel nobody else edits, an admin neither`() {
        assertFalse(may(viewer = "u2"))
        assertFalse(may(viewer = "u2", admin = true))
    }

    @Test
    fun `in a posts channel every member edits any post, a webhook's included`() {
        assertTrue(may(viewer = "u2", posts = true))
        assertTrue(may(author = null, webhook = true, viewer = "u2", posts = true))
        // A webhook's message has no author to match, even if the ids were equal.
        assertTrue(may(author = "u2", webhook = true, viewer = "u2", posts = true))
    }

    @Test
    fun `an external person edits only their own post`() {
        assertFalse(may(viewer = "u2", external = true, posts = true))
        assertFalse(may(author = null, webhook = true, viewer = "u2", external = true, posts = true))
    }

    @Test
    fun `a reply is edited by its author and the administrators only`() {
        assertFalse(may(parent = "p1", viewer = "u2", posts = true))
        assertTrue(may(parent = "p1", viewer = "u2", admin = true, posts = true))
        assertFalse(may(parent = "p1", viewer = "u2", admin = true, external = true, posts = true))
    }

    @Test
    fun `an edit by somebody else is said, the author's is not`() {
        assertFalse(ChatEditRights.editedByOther("u1", false, "U1"))
        assertTrue(ChatEditRights.editedByOther("u1", false, "u2"))
        assertTrue(ChatEditRights.editedByOther(null, true, "u2"))
    }

    @Test
    fun `the body leaves the title out when not given and sends a null expected date for never edited`() {
        assertEquals("""{"text":"a","expectedEditedAt":null}""", editBody("a", null, true, null).toString())
        assertEquals("""{"text":"a","title":"T","expectedEditedAt":"2026-12-23T10:00:00.000Z"}""", editBody("a", "T", true, "2026-12-23T10:00:00.000Z").toString())
        assertEquals("""{"text":"a"}""", editBody("a", null, false, null).toString())
    }

    @Test
    fun `an edited post says what stops it`() {
        assertEquals(PublishProblem.TitleRequired, editProblem(" ", true, "x", false))
        assertEquals(PublishProblem.TitleTooLong, editProblem("t".repeat(201), true, "x", false))
        assertEquals(PublishProblem.BodyTooLong, editProblem("t", true, "x".repeat(4001), false))
        assertEquals(PublishProblem.BodyRequired, editProblem("t", true, " ", false))
        assertEquals(null, editProblem("", false, " ", true))
        assertEquals(null, editProblem("t", true, "x", false))
    }
}
