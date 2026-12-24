package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.feature.maillist.data.MailRow
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotSame
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RowBuilderTest {
    private val rows = (1..300).map { MailRow(id = "m$it", folder = "INBOX", accountId = "a", date = NOON.minusHours(it.toLong()).toInstant().toString()) }
    private val how = RowBuilder.How(NOON, unified = true, labels = emptyList(), own = emptySet(), sentBox = false, grouped = false)
    private val builder = RowBuilder()

    @Test
    fun `a change of one row makes one new row, the others are the very same`() {
        val first = builder.build(rows, how)
        val after = builder.build(rows.map { if (it.id == "m7") it.copy(isStarred = true) else it }, how.copy(now = NOON.plusMinutes(20)))
        assertTrue(after[6].starred)
        assertEquals(listOf(6), first.indices.filter { first[it] !== after[it] })
        // A new mail above moves them without making them again.
        val moved = builder.build(listOf(rows[0].copy(id = "new")) + rows, how)
        assertSame(first[0], moved[1])
    }

    @Test
    fun `at midnight, or drawn another way, every row is made again`() {
        val first = builder.build(rows, how)
        assertEquals(ListTime.Clock("11:00"), first[0].time)
        val tomorrow = builder.build(rows, how.copy(now = NOON.plusDays(1)))
        assertEquals(ListTime.Yesterday, tomorrow[0].time)
        assertNotSame(tomorrow[0], builder.build(rows, how.copy(now = NOON.plusDays(1), unified = false))[0])
    }
}
