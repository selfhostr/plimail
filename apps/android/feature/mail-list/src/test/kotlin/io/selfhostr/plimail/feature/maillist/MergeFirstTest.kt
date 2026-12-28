package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.feature.maillist.data.MailPage
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.PageStart
import io.selfhostr.plimail.feature.maillist.data.mergeFirst
import io.selfhostr.plimail.feature.maillist.data.mergePage
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Test

/** The first page read again over the pages already there. */
class MergeFirstTest {
    private fun mail(id: String, minute: Int, thread: String? = null) =
        MailRow(id = id, folder = "INBOX", accountId = "a", date = "2026-12-03T10:%02d:00.000Z".format(minute), threadId = thread)

    private fun page(vararg rows: MailRow, next: String? = "next") = MailPage(rows.toList(), next, rows.size)

    private fun MailPage.ids() = rows.map { it.id }

    private val known = page(mail("e", 50), mail("d", 40), mail("c", 30), mail("b", 20), mail("a", 10), next = "after a")

    @Test
    fun `the rows below the fresh page stay, with the place of the next one`() {
        val merged = mergeFirst(known, page(mail("f", 55), mail("e", 50), mail("d", 40)), grouped = false)
        assertEquals(listOf("f", "e", "d", "c", "b", "a"), merged.ids())
        assertEquals("after a", merged.nextCursor)
    }

    @Test
    fun `inside the fresh page the server is right, its last row new or not`() {
        // d is gone; x, moved in, is the last row of the page.
        assertEquals(listOf("e", "x", "c", "b", "a"), mergeFirst(known, page(mail("e", 50), mail("x", 35)), grouped = false).ids())
    }

    @Test
    fun `mails of the same second keep the server's order around the end of the page`() {
        val same = page(mail("e", 50), mail("d", 40), mail("c", 40), mail("b", 40), next = "after b")
        assertEquals(listOf("e", "d", "c", "b"), mergeFirst(same, page(mail("e", 50), mail("d", 40)), grouped = false).ids())
    }

    @Test
    fun `a last row that moved does not cut the list where it was`() {
        // a got newer and closes the fresh page: c and b are still below it.
        assertEquals(listOf("e", "d", "a", "c", "b"), mergeFirst(known, page(mail("e", 50), mail("d", 40), mail("a", 39)), grouped = false).ids())
    }

    @Test
    fun `a conversation that moved up leaves its old row, a mail of the same thread stays when the list is one per mail`() {
        val list = page(mail("e", 50, "t1"), mail("d", 40, "t2"), mail("c", 30, "t3"), next = "after c")
        val fresh = page(mail("new", 55, "t3"), mail("e", 50, "t1"), mail("d", 40, "t2"))
        assertEquals(listOf("new", "e", "d"), mergeFirst(list, fresh, grouped = true).ids())
        assertEquals(listOf("new", "e", "d", "c"), mergeFirst(list, fresh, grouped = false).ids())
    }

    @Test
    fun `nothing known, or the whole list, replaces everything`() {
        val strangers = page(mail("z", 59), mail("y", 58))
        assertSame(strangers, mergeFirst(known, strangers, grouped = false))
        val whole = page(mail("e", 50), mail("d", 40), next = null)
        assertSame(whole, mergeFirst(known, whole, grouped = false))
    }

    @Test
    fun `rows only the phone gave go when the server answers`() {
        val offline = known.copy(phone = setOf("b", "a"))
        assertEquals(listOf("e", "d", "c"), mergeFirst(offline, page(mail("e", 50), mail("d", 40)), grouped = false).ids())
        // A list from the phone alone: its end is not the server's.
        val fresh = page(mail("e", 50), mail("d", 40), next = "after d")
        assertSame(fresh, mergeFirst(known.copy(nextCursor = null, phone = known.ids().toSet()), fresh, grouped = false))
    }

    @Test
    fun `the last page read again, one mail gone, explains the server's count though it brings an older one`() {
        val start = PageStart("after d", "d", mail("d", 40).date)
        // Five read of ten; the first page said nine. c left, and the page now ends with z, never read before.
        val list = known.copy(total = 9, starts = listOf(start), unchecked = setOf("c", "b", "a"), owed = 1)
        val merged = mergePage(list, start, page(mail("b", 20), mail("a", 10), mail("z", 5), next = "after z").copy(total = 9), grouped = false)
        assertEquals(listOf("e", "d", "b", "a", "z"), merged.ids())
        assertEquals("after z", merged.nextCursor)
        assertEquals(0, merged.owed)
        // The same with a page above still unread: nothing more is owed there.
        val more = mergePage(list.copy(unchecked = list.unchecked + "e"), start, page(mail("b", 20), mail("a", 10), mail("z", 5), next = "after z").copy(total = 9), grouped = false)
        assertEquals(setOf("e") to 0, more.unchecked to more.owed)
    }
}
