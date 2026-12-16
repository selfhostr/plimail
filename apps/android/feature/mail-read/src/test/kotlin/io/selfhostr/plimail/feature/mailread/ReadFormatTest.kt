package io.selfhostr.plimail.feature.mailread

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.time.Clock
import java.time.Instant
import java.time.ZoneId

class ReadFormatTest {
    private val clock = Clock.fixed(Instant.parse("2026-12-03T15:00:00Z"), ZoneId.of("Europe/Zurich"))

    private fun message(to: List<Address>, cc: List<Address> = emptyList(), accountName: String = "Perso") = ReaderMessage(
        id = MESSAGE, accountId = ACCOUNT, accountEmail = "moi@exemple.ch", folder = "INBOX", subject = null,
        fromName = "Camille", fromEmail = "camille@exemple.ch", to = to, cc = cc, replyTo = emptyList(), date = null,
        snippet = null, isRead = true, isStarred = false, accountName = accountName,
    )

    @Test
    fun `the reader's date is today, yesterday, or the day with its year`() {
        assertEquals(When(Day.Today, "10:42", "3 déc."), readWhen(Instant.parse("2026-12-03T09:42:00Z"), clock))
        assertEquals(Day.Yesterday, readWhen(Instant.parse("2026-12-02T09:42:00Z"), clock).day)
        assertEquals(When(Day.Other, "09:00", "28 nov. 2026"), readWhen(Instant.parse("2026-11-28T08:00:00Z"), clock))
        // Réglages > Apparence > Format de l'heure on 12 hours.
        assertEquals(When(Day.Today, "10:42 AM", "3 déc."), readWhen(Instant.parse("2026-12-03T09:42:00Z"), clock, h24 = false))
    }

    @Test
    fun `the user's own address is said as the mailbox, each name once`() {
        val to = listOf(Address("", "MOI@exemple.ch"), Address("Luc Favre", "luc@exemple.ch"))
        val cc = listOf(Address("", "ana@exemple.ch"), Address("Luc Favre", "luc@exemple.ch"))
        assertEquals(listOf("Perso", "Luc Favre", "ana@exemple.ch"), recipientNames(message(to, cc)))
        // A mailbox without a name falls back to the address.
        assertEquals(listOf("moi@exemple.ch"), recipientNames(message(listOf(Address("", "moi@exemple.ch")), accountName = "")))
        assertEquals(emptyList<String>(), recipientNames(message(emptyList())))
    }
}
