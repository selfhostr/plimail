package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.feature.maillist.data.FolderRules
import io.selfhostr.plimail.feature.maillist.data.FolderRules.Check
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class FolderRulesTest {
    private fun f(path: String, special: String? = null, delimiter: String = "/"): MailFolder =
        PlimailHttp.json.decodeFromString(
            MailFolder.serializer(),
            folder(ACCOUNT_A, path, path.substringAfterLast(delimiter), special).replace("\"delimiter\":\"/\"", "\"delimiter\":\"$delimiter\""),
        )

    private val list = listOf(f("INBOX"), f("Sent", "Sent"), f("Projets"), f("Projets/2026"), f("Clients"))

    @Test
    fun `a move is checked as the server would`() {
        val sub = list[3]
        assertEquals(Check.Ok, FolderRules.check(list, sub, null))
        assertEquals(Check.Same, FolderRules.check(list, sub, "Projets"))
        assertEquals(Check.IntoItself, FolderRules.check(list, list[2], "Projets/2026"))
        assertEquals(Check.Protected, FolderRules.check(list, list[1], "Projets"))
        assertEquals(Check.Exists, FolderRules.check(list + f("Clients/2026"), sub, "Clients"))
        assertEquals("Projets", FolderRules.currentParent(list, sub))
        assertNull(FolderRules.currentParent(list, list[2]))
        assertEquals(1, FolderRules.subfolders(list, list[2]))
    }

    @Test
    fun `Courier, everything under INBOX, the top is INBOX dot`() {
        val courier = listOf(f("INBOX", delimiter = "."), f("INBOX.Sent", "Sent", "."), f("INBOX.Projets", delimiter = "."), f("INBOX.Projets.2026", delimiter = "."))
        assertEquals("INBOX.2026", FolderRules.movedPath(courier, courier[3], null))
        assertNull(FolderRules.currentParent(courier, courier[2]))
        assertEquals("INBOX.Projets.Budget", FolderRules.createdPath(courier, "Budget", "INBOX.Projets"))
        assertEquals("INBOX.Projets.Budget", FolderRules.renamedPath(courier[3], "Budget"))
    }

    @Test
    fun `the paths a create and a rename would take, to see a name already there`() {
        assertEquals("Projets/2026", FolderRules.createdPath(list, " 2026 ", "Projets"))
        assertEquals("Factures/2027", FolderRules.createdPath(list, "Factures//2027", null))
        assertEquals("Projets/Budget", FolderRules.renamedPath(list[3], "Budget"))
        assertEquals(true, FolderRules.taken(list, "inbox"))
        assertEquals(false, FolderRules.taken(list, "projets"))
    }

    @Test
    fun `the name rules of the server`() {
        assertEquals(FolderRules.NameError.Empty, FolderRules.nameError("  "))
        assertEquals(FolderRules.NameError.TooLong, FolderRules.nameError("a".repeat(256)))
        assertEquals(FolderRules.NameError.Invalid, FolderRules.nameError("a\tb"))
        assertNull(FolderRules.nameError("Projets 2027"))
    }
}
