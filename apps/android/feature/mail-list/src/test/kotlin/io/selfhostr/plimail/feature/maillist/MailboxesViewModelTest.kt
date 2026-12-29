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
import org.junit.jupiter.api.Assertions.assertNull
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
    private val repo = MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), network, mock.grouping())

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
            """{"total":5,"byAccount":{},"snapshots":{},"complete":true,"snoozed":0,"scheduled":{"pending":2,"attention":1}}""",
        )
        val vm = MailboxesViewModel(repo)
        val s = vm.state.await { st -> !st.loading && st.unreadTotal != null && st.scheduled > 0 && st.sections.none { it.loading } }
        assertEquals(5, s.unreadTotal)
        assertEquals(3, s.scheduled)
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

    // ---- Folder management --------------------------------------------------------------------------------------

    private fun projects(): MailboxesViewModel {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on(
            "GET /api/accounts/$ACCOUNT_A/folders",
            200,
            "[${folder(ACCOUNT_A, "INBOX", "INBOX")},${folder(ACCOUNT_A, "Sent", "Sent", "Sent")},${folder(ACCOUNT_A, "Projets", "Projets")}," +
                "${folder(ACCOUNT_A, "Projets/2026", "2026")},${folder(ACCOUNT_A, "Clients", "Clients")}]",
        )
        return MailboxesViewModel(repo)
    }

    private suspend fun MailboxesViewModel.ready(): MailboxesUiState =
        state.await { st -> !st.loading && st.sections.isNotEmpty() && st.sections.none { it.loading } }

    private fun MailboxesUiState.item(path: String) = sections[0].folders.first { it.path == path }

    @Test
    fun `a new folder at the top of the account, then its notice`() = runBlocking<Unit> {
        val vm = projects()
        vm.ready()
        routes.on("POST /api/mail/folders", 200, """{"ok":true,"path":"Factures/2027"}""")
        vm.newFolder(ACCOUNT_A, null)
        vm.state.await { it.manage == FolderManage.Name(ACCOUNT_A) }
        vm.submitName("  Factures/2027 ")
        assertEquals(
            """{"accountId":"$ACCOUNT_A","name":"Factures/2027"}""",
            routes.take("POST /api/mail/folders").body.readUtf8(),
        )
        val s = vm.state.await { it.notice != null }
        assertEquals(MailboxesNotice.FolderCreated("Factures/2027"), s.notice)
        assertNull(s.manage)
    }

    @Test
    fun `a subfolder whose name is taken, or no name, keeps the dialog open and asks nothing`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        vm.newFolder(ACCOUNT_A, s.item("Projets"))
        vm.submitName("2026")
        vm.state.await { (it.manage as? FolderManage.Name)?.error == FolderNameError.Exists }
        vm.clearNameError()
        vm.submitName("   ")
        vm.state.await { (it.manage as? FolderManage.Name)?.error == FolderNameError.Empty }
        vm.dismissManage()
        // INBOX is taken at the top in any case.
        vm.newFolder(ACCOUNT_A, null)
        vm.submitName("inbox")
        vm.state.await { (it.manage as? FolderManage.Name)?.error == FolderNameError.Exists }
        vm.dismissManage()
        vm.state.await { it.manage == null }
        assertEquals(0, routes.count("POST /api/mail/folders"))
    }

    @Test
    fun `rename the open folder, the list follows it`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        vm.showFolder(ACCOUNT_A, "Projets/2026")
        routes.on("POST /api/mail/folders/rename", 200, """{"ok":true,"newPath":"Projets/Budget"}""")
        vm.askRename(ACCOUNT_A, s.item("Projets/2026"))
        assertEquals("2026", vm.state.await { it.manage is FolderManage.Name }.let { (it.manage as FolderManage.Name).rename?.leaf })
        vm.submitName("Budget")
        assertEquals(
            """{"accountId":"$ACCOUNT_A","oldPath":"Projets/2026","newName":"Budget"}""",
            routes.take("POST /api/mail/folders/rename").body.readUtf8(),
        )
        vm.state.await { repo.current.value == Mailbox.Folder(ACCOUNT_A, "Projets/Budget") }
    }

    @Test
    fun `rename to a name taken at that place is refused, the same name asks nothing`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        vm.askRename(ACCOUNT_A, s.item("Projets"))
        vm.submitName("Clients")
        vm.state.await { (it.manage as? FolderManage.Name)?.error == FolderNameError.Exists }
        vm.submitName("Projets")
        vm.state.await { it.manage == null }
        assertEquals(0, routes.count("POST /api/mail/folders/rename"))
    }

    @Test
    fun `INBOX and the special folders cannot be renamed, moved or deleted`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        for (path in listOf("INBOX", "Sent")) {
            vm.askRename(ACCOUNT_A, s.item(path))
            vm.askMove(ACCOUNT_A, s.item(path))
            vm.askDelete(ACCOUNT_A, s.item(path))
            vm.state.await { it.manage == null }
        }
        assertFalse(s.item("Sent").own)
        assertTrue(s.item("Projets").own)
    }

    @Test
    fun `delete the open folder, confirmed first, its subfolders counted, then back to every mailbox`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        vm.showFolder(ACCOUNT_A, "Projets")
        routes.on("POST /api/mail/folders/delete", 200, """{"ok":true}""")
        vm.askDelete(ACCOUNT_A, s.item("Projets"))
        assertEquals(1, vm.state.await { it.manage is FolderManage.Delete }.let { (it.manage as FolderManage.Delete).subfolders })
        vm.confirmDelete()
        assertEquals("""{"accountId":"$ACCOUNT_A","path":"Projets"}""", routes.take("POST /api/mail/folders/delete").body.readUtf8())
        val after = vm.state.await { it.notice != null }
        assertEquals(MailboxesNotice.FolderDeleted(FolderKind.Other("Projets")), after.notice)
        assertEquals(Mailbox.Unified, repo.current.value)
    }

    @Test
    fun `move to only the places the server takes, then Annuler moves it back`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        vm.askMove(ACCOUNT_A, s.item("Projets/2026"))
        val move = vm.state.await { it.manage is FolderManage.Move }.manage as FolderManage.Move
        assertEquals("noe@exemple.ch", move.email)
        // The top and every folder but its parent (already there) and itself.
        assertEquals(listOf(null, "INBOX", "Sent", "Clients"), move.choices.map { it.parentPath })

        routes.on("POST /api/mail/folders/move", 200, """{"ok":true,"newPath":"Clients/2026"}""")
        routes.on("POST /api/mail/folders/move", 200, """{"ok":true,"newPath":"Projets/2026"}""")
        vm.moveTo("Clients")
        assertEquals(
            """{"accountId":"$ACCOUNT_A","path":"Projets/2026","parentPath":"Clients"}""",
            routes.take("POST /api/mail/folders/move").body.readUtf8(),
        )
        assertTrue(vm.state.await { it.notice is MailboxesNotice.FolderMoved }.notice is MailboxesNotice.FolderMoved)
        vm.undoNotice()
        vm.state.await { it.notice == null }
        assertEquals(
            """{"accountId":"$ACCOUNT_A","path":"Clients/2026","parentPath":"Projets"}""",
            routes.take("POST /api/mail/folders/move").body.readUtf8(),
        )
    }

    @Test
    fun `a move to the top sends parentPath null`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        routes.on("POST /api/mail/folders/move", 200, """{"ok":true,"newPath":"2026"}""")
        vm.askMove(ACCOUNT_A, s.item("Projets/2026"))
        vm.moveTo(null)
        assertEquals(
            """{"accountId":"$ACCOUNT_A","path":"Projets/2026","parentPath":null}""",
            routes.take("POST /api/mail/folders/move").body.readUtf8(),
        )
    }

    @Test
    fun `the server's refusal is said in words`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        routes.on("POST /api/mail/folders/move", 400, """{"error":"Special folders cannot be moved.","code":"protected"}""")
        routes.on("POST /api/mail/folders/move", 409, """{"error":"A folder with this name already exists there","code":"exists"}""")
        routes.on("POST /api/mail/folders/move", 404, """{"error":"Folder not found","code":"not_found"}""")
        for (expected in listOf(FolderFailure.Protected, FolderFailure.Exists, FolderFailure.NotFound)) {
            vm.askMove(ACCOUNT_A, s.item("Clients"))
            vm.moveTo("Projets")
            val notice = vm.state.await { (it.notice as? MailboxesNotice.FolderFailed)?.failure == expected }.notice
            assertEquals(MailboxesNotice.FolderFailed(expected), notice)
        }
        routes.on("POST /api/mail/folders", 500, """{"error":"Failed to create folder"}""")
        vm.newFolder(ACCOUNT_A, null)
        vm.submitName("Nouveau")
        assertEquals(
            MailboxesNotice.FolderFailed(FolderFailure.Create),
            vm.state.await { (it.notice as? MailboxesNotice.FolderFailed)?.failure == FolderFailure.Create }.notice,
        )
    }

    @Test
    fun `without a network nothing is sent`() = runBlocking<Unit> {
        val vm = projects()
        val s = vm.ready()
        network.online.value = false
        vm.askDelete(ACCOUNT_A, s.item("Clients"))
        vm.confirmDelete()
        assertEquals(MailboxesNotice.FolderFailed(FolderFailure.Offline), vm.state.await { it.notice != null }.notice)
        assertEquals(0, routes.count("POST /api/mail/folders/delete"))
    }

    // ---- The tree of « Boîtes » ---------------------------------------------------------------------------------

    private fun twoAccounts() {
        routes.on(
            "GET /api/accounts",
            200,
            "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")},${account(ACCOUNT_B, "Hello", "hello@exemple.ch", "#2fd17c")}]",
        )
        routes.on(
            "GET /api/accounts/$ACCOUNT_A/folders",
            200,
            "[${folder(ACCOUNT_A, "INBOX", "INBOX", unread = 3)},${folder(ACCOUNT_A, "Clients", "Clients")}," +
                "${folder(ACCOUNT_A, "Clients/Rey", "Rey", unread = 2)},${folder(ACCOUNT_A, "Clients/Rey/2026", "2026")}]",
        )
        routes.on("GET /api/accounts/$ACCOUNT_B/folders", 200, "[${folder(ACCOUNT_B, "INBOX", "INBOX")}]")
    }

    @Test
    fun `everything closed, one mailbox opens at a time, and it is remembered`() = runBlocking<Unit> {
        twoAccounts()
        val memory = FolderMenuMemory()
        val vm = MailboxesViewModel(repo, menu = memory)
        val s = vm.ready()
        assertEquals(listOf(false, false), s.sections.map { it.open })
        assertEquals(3, s.sections[0].inboxUnread)
        vm.toggleAccount(ACCOUNT_A)
        vm.state.await { it.sections.map { a -> a.open } == listOf(true, false) }
        vm.toggleAccount(ACCOUNT_B)
        vm.state.await { it.sections.map { a -> a.open } == listOf(false, true) }
        vm.toggleFolder(ACCOUNT_A, "Clients")
        vm.state.await { it.sections[0].openFolders == setOf("Clients") }
        val again = MailboxesViewModel(repo, menu = memory).ready()
        assertEquals(listOf(false, true), again.sections.map { it.open })
        assertEquals(setOf("Clients"), again.sections[0].openFolders)
    }

    @Test
    fun `at the arrival the open folder's mailbox is open, down to that folder`() = runBlocking<Unit> {
        twoAccounts()
        repo.select(Mailbox.Folder(ACCOUNT_A, "Clients/Rey/2026"))
        val vm = MailboxesViewModel(repo)
        val s = vm.state.await { it.sections.firstOrNull()?.openFolders?.size == 2 }
        assertTrue(s.sections[0].open)
        assertFalse(s.sections[1].open)
        assertEquals(setOf("Clients", "Clients/Rey"), s.sections[0].openFolders)
    }

    @Test
    fun `a lone mailbox is open`() = runBlocking<Unit> {
        val vm = projects()
        assertTrue(vm.state.await { it.sections.firstOrNull()?.open == true }.sections[0].openFolders.isEmpty())
    }
}
