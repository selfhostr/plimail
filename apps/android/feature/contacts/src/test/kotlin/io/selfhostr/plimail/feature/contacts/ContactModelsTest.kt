package io.selfhostr.plimail.feature.contacts

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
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

    @Test
    fun `the index jumps to the letter under the finger, else the next one with contacts, else the last`() {
        val available = listOf("B", "D", "M", "#")
        assertEquals("B", indexTarget(-5f, 20f, available))
        assertEquals("B", indexTarget(10f, 20f, available))
        assertEquals("D", indexTarget(3 * 20f + 1, 20f, available))
        assertEquals("M", indexTarget(5 * 20f, 20f, available))
        assertEquals("#", indexTarget(20 * 20f, 20f, available))
        assertEquals("#", indexTarget(10_000f, 20f, available))
        assertNull(indexTarget(10f, 20f, emptyList()))
        assertEquals(26, IndexLetters.size)
    }

    @Test
    fun `a letter's heading sits after the rows of the groups before it`() {
        val people = listOf("Anna", "Alain", "Bea", "Chloé").mapIndexed { i, n -> ContactSummary("$i", ContactSource.Local, n, null) }
        val state = ContactsListUiState(groups = groupByLetter(people), loading = false)
        assertEquals(0, headerIndex(state, "A"))
        assertEquals(3, headerIndex(state, "B"))
        assertEquals(5, headerIndex(state, "C"))
    }

    @Test
    fun `the check is on once the draft can be saved, off while loading or saving`() {
        assertFalse(ContactEditUiState().canSave)
        assertTrue(ContactEditUiState(draft = ContactDraft(firstName = "Ann")).canSave)
        assertTrue(ContactEditUiState(draft = ContactDraft(emails = listOf(" ann@exemple.ch "))).canSave)
        // The server's contacts need a name or an address; a book takes an organization alone.
        assertFalse(ContactEditUiState(draft = ContactDraft(organization = "Atelier")).canSave)
        assertTrue(ContactEditUiState(target = ContactSource.Book("b1"), draft = ContactDraft(organization = "Atelier")).canSave)
        assertFalse(ContactEditUiState(draft = ContactDraft(firstName = "Ann"), saving = true).canSave)
        assertFalse(ContactEditUiState(draft = ContactDraft(firstName = "Ann"), loading = true).canSave)
    }
}
