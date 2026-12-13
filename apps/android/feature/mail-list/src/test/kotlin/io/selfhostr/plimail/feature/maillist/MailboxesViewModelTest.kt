package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MemoryMailCache
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

class MailboxesViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_test")
    private val routes = Routes(mock)
    private val network = TestNetwork()
    private val repo = MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), network)

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `accounts with their folders, special ones first, hidden ones apart, the error dot`() = runBlocking<Unit> {
        routes.on(
            "GET /api/accounts",
            200,
            "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")},${account(ACCOUNT_B, "Hello", "hello@exemple.ch", "#2fd17c", syncError = "AUTH")}]",
        )
        routes.on(
            "GET /api/accounts/$ACCOUNT_A/folders",
            200,
            "[${folder(ACCOUNT_A, "Projets", "Projets")},${folder(ACCOUNT_A, "Trash", "Trash", "Trash")},${folder(ACCOUNT_A, "INBOX", "INBOX", unread = 3)}," +
                "${folder(ACCOUNT_A, "Sent", "Sent", "Sent")},${folder(ACCOUNT_A, "Vieux", "Vieux", synced = false)}]",
        )
        routes.on("GET /api/accounts/$ACCOUNT_B/folders", 200, "[${folder(ACCOUNT_B, "INBOX", "INBOX", unread = 2)}]")
        routes.on(
            "GET /api/mail/unread-counts",
            200,
            """{"total":5,"byAccount":{},"snapshots":{},"complete":true,"snoozed":0,"scheduled":{"pending":0,"attention":0}}""",
        )
        val vm = MailboxesViewModel(repo)
        val s = vm.state.await { st -> !st.loading && st.unreadTotal != null && st.sections.none { it.loading } }
        assertEquals(5, s.unreadTotal)
        val (a, b) = s.sections
        assertEquals(
            listOf(FolderKind.Inbox, FolderKind.Sent, FolderKind.Trash, FolderKind.Other("Projets")),
            a.folders.map { it.kind },
        )
        assertEquals(3, a.folders[0].unread)
        assertEquals(listOf("Vieux"), a.hidden.map { it.path })
        assertFalse(a.error)
        assertTrue(b.error)
        assertEquals("HE", b.chip.initials)

        vm.toggleHidden(ACCOUNT_A)
        assertTrue(vm.state.await { it.sections[0].showHidden }.sections[0].showHidden)
        vm.showFolder(ACCOUNT_A, "Sent")
        assertEquals(Mailbox.Folder(ACCOUNT_A, "Sent"), repo.current.value)
    }

    @Test
    fun `no account list, the retry is offered`() = runBlocking<Unit> {
        routes.on("GET /api/accounts", 503, """{"error":"down"}""")
        val s = MailboxesViewModel(repo).state.await { it.failed }
        assertTrue(s.sections.isEmpty())
    }

    @Test
    fun `the labels are listed and one opens the messages that hold it`() = runBlocking<Unit> {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on("GET /api/accounts/$ACCOUNT_A/folders", 200, "[${folder(ACCOUNT_A, "INBOX", "INBOX")}]")
        routes.on("GET /api/labels", 200, labels())
        val vm = MailboxesViewModel(repo)
        val s = vm.state.await { it.labels.size == 2 }
        assertEquals(listOf("Factures", "Travail"), s.labels.map { it.name })
        vm.showLabel(LABEL_WORK, "Travail")
        assertEquals(Mailbox.Label(LABEL_WORK, "Travail"), repo.current.value)
    }
}
