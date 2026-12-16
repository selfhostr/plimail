package io.selfhostr.plimail.feature.compose

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RecipientCacheTest {
    @Test
    fun `the last used comes first, once whatever its case, and keeps a known name`() {
        val kept = listOf(Recipient("camille@exemple.ch", "Camille Rochat"), Recipient("luc@exemple.ch"))
        val next = rememberedRecipients(kept, listOf(Recipient("Camille@Exemple.ch"), Recipient("lea@exemple.ch", "Léa")))
        assertEquals(
            listOf(Recipient("Camille@Exemple.ch", "Camille Rochat"), Recipient("lea@exemple.ch", "Léa"), Recipient("luc@exemple.ch")),
            next,
        )
    }

    @Test
    fun `the list is bounded, the oldest go first`() {
        val kept = (1..MAX_KEPT_RECIPIENTS).map { Recipient("a$it@exemple.ch") }
        val next = rememberedRecipients(kept, listOf(Recipient("nouveau@exemple.ch")))
        assertEquals(MAX_KEPT_RECIPIENTS, next.size)
        assertEquals("nouveau@exemple.ch", next.first().email)
        assertTrue(next.none { it.email == "a$MAX_KEPT_RECIPIENTS@exemple.ch" })
    }

    @Test
    fun `matches every word in the address or the name`() {
        val kept = listOf(Recipient("camille@exemple.ch", "Camille Rochat"), Recipient("luc@autre.ch", "Luc Martin"))
        assertEquals(listOf("camille@exemple.ch"), matchingRecipients(kept, "cam roch", 8).map { it.email })
        assertEquals(listOf("luc@autre.ch"), matchingRecipients(kept, "autre", 8).map { it.email })
        assertEquals(emptyList<Recipient>(), matchingRecipients(kept, "  ", 8))
    }

    @Test
    fun `the server's suggestions come first, then the kept ones it did not give`() {
        val server = listOf(Recipient("camille@exemple.ch", "Camille"))
        val local = listOf(Recipient("CAMILLE@exemple.ch"), Recipient("cam@autre.ch"))
        assertEquals(listOf("camille@exemple.ch", "cam@autre.ch"), mergedSuggestions(server, local).map { it.email })
    }
}
