package io.selfhostr.plimail.feature.contacts

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class ContactModelsTest {
    @Test
    fun `initials fold accents and put the rest under #`() {
        assertEquals("E", initialOf("Émile"))
        assertEquals("L", initialOf(" léa"))
        assertEquals("#", initialOf("42@exemple.ch"))
        assertEquals("#", initialOf(""))
    }

    @Test
    fun `a card with a display name only fills the first name field`() {
        val card = ContactCard(id = "1", source = ContactSource.Local, name = "Mathieu", emails = listOf(LabeledValue("m@exemple.ch")))
        assertEquals("Mathieu", ContactDraft.from(card).firstName)
        val byEmail = card.copy(name = "m@exemple.ch")
        assertEquals("", ContactDraft.from(byEmail).firstName)
    }

}
