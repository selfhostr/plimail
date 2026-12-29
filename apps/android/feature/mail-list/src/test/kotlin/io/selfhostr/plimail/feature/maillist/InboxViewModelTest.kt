package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.core.network.LiveMail
import io.selfhostr.plimail.core.network.MailNews
import io.selfhostr.plimail.core.network.PictureCache
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.PushedMail
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MemoryMailCache
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.maillist.data.FailReason
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailAction
import io.selfhostr.plimail.feature.maillist.data.MailFailure
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

class InboxViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_test")
    private val routes = Routes(mock)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val network = TestNetwork()
    private val repo = MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), network, mock.grouping())
    private val undo = UndoCenter(scope, windowMs = 300)

    private val today = row("11111111-0000-4000-8000-000000000001", "2026-12-03T09:42:00.000Z", count = 3, unread = 2, attachments = true)
    private fun String.id() = Regex("\"id\":\"([^\"]+)\"").find(this)!!.groupValues[1]

    private val yesterday = row("22222222-0000-4000-8000-000000000002", "2026-12-02T08:00:00.000Z", from = "GitHub", read = true)

    init {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
    }

    private fun vm() = InboxViewModel(repo, { NOON }, undo)

    @AfterEach
    fun close() {
        scope.cancel()
        mock.close()
    }

    @Test
    fun `off by default the list reads one row per mail, turned on it reads conversations again`() = runBlocking<Unit> {
        val grouping = mock.grouping(on = false)
        val flat = MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), network, grouping)
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = InboxViewModel(flat, { NOON }, undo)
        assertNull(routes.take("GET /api/mail/messages").requestUrl!!.queryParameter("threaded"))
        vm.state.await { it.rows.size == 2 }

        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        grouping.setGrouped(true)
        assertEquals("true", routes.take("GET /api/mail/messages").requestUrl!!.queryParameter("threaded"))
    }

    @Test
    fun `the unified inbox reads threaded pages and draws them`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday, next = "c1"))
        routes.on("GET /api/mail/messages", 200, list(row("33333333-0000-4000-8000-000000000003", "2026-11-20T08:00:00.000Z")))
        val vm = vm()
        val first = routes.take("GET /api/mail/messages").requestUrl!!
        assertEquals("true", first.queryParameter("threaded"))
        assertEquals("50", first.queryParameter("limit"))
        assertNull(first.queryParameter("accountId"))

        val s = vm.state.await { it.rows.size == 2 }
        val top = s.rows[0]
        assertEquals("Camille Rochat", top.sender)
        assertEquals(ListTime.Clock("10:42"), top.time)
        assertTrue(top.today && top.unread && top.attachments)
        assertEquals(3, top.count)
        assertEquals(0xFF7DA9FFL, top.accountColor)
        assertEquals(ListTime.Yesterday, s.rows[1].time)
        assertFalse(s.rows[1].today || s.rows[1].unread)
        assertFalse(s.endReached)

        vm.loadMore()
        assertEquals("c1", routes.take("GET /api/mail/messages").requestUrl!!.queryParameter("cursor"))
        val more = vm.state.await { it.rows.size == 3 }
        assertTrue(more.endReached)
        assertEquals(ListTime.Day("20 nov."), more.rows[2].time)
    }

    @Test
    fun `a folder of one account is asked by account and path, without the account colour`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today))
        repo.select(Mailbox.Folder(ACCOUNT_A, "Projets/2026"))
        val vm = vm()
        val url = routes.take("GET /api/mail/messages").requestUrl!!
        assertEquals(ACCOUNT_A, url.queryParameter("accountId"))
        assertEquals("Projets/2026", url.queryParameter("folder"))
        // The accounts come by a request of their own, before or after the list.
        val s = vm.state.await { it.rows.isNotEmpty() && (it.title as? InboxTitle.Folder)?.account != null }
        assertNull(s.rows[0].accountColor)
        val title = s.title as InboxTitle.Folder
        assertEquals(FolderKind.Other("Projets/2026"), title.kind)
        // Whose folder it is comes with it, for its colour.
        assertEquals(ACCOUNT_A, title.account?.id)
    }

    @Test
    fun `swipe right marks read at once and puts it back when the server refuses`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(yesterday, today))
        routes.on("POST /api/mail/messages/bulk-read", 500, """{"error":"boom"}""")
        val vm = vm()
        val id = vm.state.await { it.rows.size == 2 }.rows[1].id
        vm.toggleRead(id)
        assertEquals("""{"ids":["$id"],"read":true}""", routes.take("POST /api/mail/messages/bulk-read").body.readUtf8())
        val back = vm.state.await { it.notice is Notice.Failed }
        assertTrue(back.rows[1].unread)
        assertEquals(MailAction.Read, (back.notice as Notice.Failed).failure.action)
    }

    @Test
    fun `swipe left archives, and the row comes back without an archive folder`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/bulk-archive", 200, """{"ok":true,"archived":[],"noArchiveFolder":["$ACCOUNT_A"]}""")
        val vm = vm()
        val id = vm.state.await { it.rows.size == 2 }.rows[1].id
        vm.archive(id)
        routes.take("POST /api/mail/messages/bulk-archive")
        val s = vm.state.await { it.notice is Notice.Failed }
        assertEquals(FailReason.NoArchiveFolder, (s.notice as Notice.Failed).failure.reason)
        assertEquals(2, vm.state.await { it.rows.size == 2 }.rows.size)
    }

    @Test
    fun `an archive the server refuses while the person is away is told once at the next opening, with the subject`() = runBlocking<Unit> {
        val kept = MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), network, mock.grouping(), undo = undo)
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/bulk-archive", 200, """{"ok":true,"archived":[],"noArchiveFolder":["$ACCOUNT_A"]}""")
        var looking = true
        undo.visible = { looking }
        val vm = InboxViewModel(kept, { NOON }, undo)
        val id = vm.state.await { it.rows.size == 2 }.rows[1].id
        vm.archive(id)
        // The app leaves the screen: the held archive goes now, and its refusal comes while nobody looks.
        looking = false
        undo.flush()
        routes.take("POST /api/mail/messages/bulk-archive")
        val end = System.currentTimeMillis() + 5_000
        while (undo.hidden.value.isNotEmpty()) {
            check(System.currentTimeMillis() < end) { "the archive did not end" }
            Thread.sleep(5)
        }
        assertNull(undo.toast.value)
        assertNull(vm.state.value.notice)
        looking = true
        undo.tellMissed()
        val told = undo.toast.value!!.text
        assertEquals(R.string.mail_error_no_archive_folder, told.res)
        assertEquals("Réunion de jeudi", told.subject)
        undo.dismiss(undo.toast.value!!.id)
        undo.tellMissed()
        assertNull(undo.toast.value)
    }

    @Test
    fun `an archive is held for the undo window, and Annuler keeps the mail without a server call`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        val (a, b) = vm.state.await { it.rows.size == 2 }.rows.map { it.id }
        vm.archive(a)
        assertEquals(listOf(b), vm.state.await { it.rows.size == 1 }.rows.map { it.id })
        assertTrue(undo.toast.value!!.undoable)
        vm.undo()
        assertEquals(listOf(a, b), vm.state.await { it.rows.size == 2 }.rows.map { it.id })
        Thread.sleep(500)
        assertEquals(0, routes.count("POST /api/mail/messages/bulk-archive"))
    }

    @Test
    fun `junk calls mail markSpam for each selected message after the undo window`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/${today.id()}/spam", 200, """{"ok":true,"folder":"Junk","newUid":5}""")
        val vm = vm()
        val s = vm.state.await { it.rows.size == 2 }
        vm.select(s.rows[0].id)
        vm.junkSelection()
        routes.take("POST /api/mail/messages/${s.rows[0].id}/spam")
        assertEquals(listOf(s.rows[1].id), vm.state.await { it.rows.size == 1 }.rows.map { it.id })
        assertEquals(0, routes.count("POST /api/mail/messages/bulk-move"))
    }

    @Test
    fun `an account without a junk folder keeps the mail and says why`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/${today.id()}/spam", 422, """{"error":"No Junk folder configured for this account"}""")
        val vm = vm()
        val s = vm.state.await { it.rows.size == 2 }
        vm.select(s.rows[0].id)
        vm.junkSelection()
        val failed = vm.state.await { it.notice is Notice.Failed }
        assertEquals(FailReason.NoJunkFolder, (failed.notice as Notice.Failed).failure.reason)
        assertEquals(2, vm.state.await { it.rows.size == 2 }.rows.size)
    }

    @Test
    fun `in a junk folder the selection is put back with mail markHam`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("GET /api/accounts/$ACCOUNT_A/folders", 200, "[${folder(ACCOUNT_A, "INBOX", "INBOX")},${folder(ACCOUNT_A, "Junk", "Junk", special = "Junk")}]")
        routes.on("POST /api/mail/messages/${today.id()}/ham", 200, """{"ok":true,"folder":"INBOX","newUid":5}""")
        repo.refreshAccounts()
        repo.refreshFolders(ACCOUNT_A)
        repo.select(Mailbox.Folder(ACCOUNT_A, "Junk"))
        val vm = vm()
        val s = vm.state.await { it.rows.size == 2 && it.inJunk }
        vm.select(s.rows[0].id)
        vm.notSpamSelection()
        routes.take("POST /api/mail/messages/${s.rows[0].id}/ham")
        assertEquals(listOf(s.rows[1].id), vm.state.await { it.rows.size == 1 }.rows.map { it.id })
        assertEquals(0, routes.count("POST /api/mail/messages/${s.rows[0].id}/spam"))
    }

    @Test
    fun `rows draw the labels the user has as chips`() = runBlocking<Unit> {
        routes.on("GET /api/labels", 200, labels())
        routes.on("GET /api/mail/messages", 200, list(row(today.id(), "2026-12-03T09:42:00.000Z", labels = listOf(LABEL_WORK, "gone"))))
        val vm = vm()
        val s = vm.state.await { it.rows.size == 1 && it.allLabels.size == 2 }
        assertEquals(listOf("Travail"), s.rows[0].labels.map { it.name })
        assertEquals(listOf(LABEL_WORK, "gone"), s.rows[0].labelIds)
        assertEquals(0xFF3366FFL, s.rows[0].labels[0].color)
    }

    @Test
    fun `a label filters the list with the label query and shows its name`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today))
        val vm = vm()
        vm.state.await { it.rows.size == 1 }
        repo.select(Mailbox.Label(LABEL_BILLS, "Factures"))
        val s = vm.state.await { it.title == InboxTitle.Label("Factures") && it.accounts.isNotEmpty() }
        assertEquals(1, s.accounts.size)
        var request = routes.take("GET /api/mail/messages")
        while (request.requestUrl!!.queryParameter("label") == null) request = routes.take("GET /api/mail/messages")
        assertEquals(LABEL_BILLS, request.requestUrl!!.queryParameter("label"))
    }

    @Test
    fun `the label picker adds and removes labels on the whole selection`() = runBlocking<Unit> {
        routes.on("GET /api/labels", 200, labels())
        routes.on("GET /api/mail/messages", 200, list(row(today.id(), "2026-12-03T09:42:00.000Z", labels = listOf(LABEL_WORK)), yesterday))
        routes.on("POST /api/labels/apply", 200, """{"ok":true,"updated":["${today.id()}","${yesterday.id()}"],"failed":[]}""")
        val vm = vm()
        val s = vm.state.await { it.rows.size == 2 && it.allLabels.size == 2 }
        vm.select(s.rows[0].id)
        vm.select(s.rows[1].id)
        vm.labelSelection()
        // The picker sees what each selected message holds.
        assertEquals(listOf(listOf(LABEL_WORK), emptyList<String>()), vm.state.await { it.labelPicker != null }.labelPicker)
        vm.applyLabels(add = listOf(LABEL_BILLS), remove = listOf(LABEL_WORK))
        val body = routes.take("POST /api/labels/apply").body.readUtf8()
        assertTrue(body.contains("\"add\":[\"$LABEL_BILLS\"]") && body.contains("\"remove\":[\"$LABEL_WORK\"]"), body)
        val after = vm.state.await { st -> st.rows.all { it.labelIds == listOf(LABEL_BILLS) } }
        assertFalse(after.selecting)
        assertNull(after.labelPicker)
    }

    @Test
    fun `labels the server refused go back on the row and say so`() = runBlocking<Unit> {
        routes.on("GET /api/labels", 200, labels())
        routes.on("GET /api/mail/messages", 200, list(today))
        routes.on("POST /api/labels/apply", 200, """{"ok":true,"updated":[],"failed":[{"id":"${today.id()}","reason":"not_found"}]}""")
        val vm = vm()
        val s = vm.state.await { it.rows.size == 1 }
        vm.select(s.rows[0].id)
        vm.applyLabels(add = listOf(LABEL_BILLS), remove = emptyList())
        val failed = vm.state.await { it.notice is Notice.Failed }
        assertEquals(MailAction.Label, (failed.notice as Notice.Failed).failure.action)
        assertEquals(emptyList<String>(), vm.state.await { it.rows[0].labelIds.isEmpty() }.rows[0].labelIds)
    }

    @Test
    fun `Annuler after a swipe to read sends the opposite`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(yesterday, today))
        routes.on("POST /api/mail/messages/bulk-read", 200, """{"ok":true,"updated":[]}""")
        val vm = vm()
        val id = vm.state.await { it.rows.size == 2 }.rows[1].id
        vm.toggleRead(id)
        assertEquals("""{"ids":["$id"],"read":true}""", routes.take("POST /api/mail/messages/bulk-read").body.readUtf8())
        vm.undo()
        assertEquals("""{"ids":["$id"],"read":false}""", routes.take("POST /api/mail/messages/bulk-read").body.readUtf8())
    }

    @Test
    fun `a full swipe left trashes after the undo window, and Annuler keeps the mail`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/bulk-delete", 200, """{"ok":true,"deleted":["${"22222222-0000-4000-8000-000000000002"}"],"failed":[]}""")
        val vm = vm()
        val (a, b) = vm.state.await { it.rows.size == 2 }.rows.map { it.id }

        vm.trash(a)
        vm.state.await { it.rows.size == 1 }
        assertTrue(undo.toast.value!!.undoable)
        vm.undo()
        assertEquals(listOf(a, b), vm.state.await { it.rows.size == 2 }.rows.map { it.id })
        Thread.sleep(500)
        assertEquals(0, routes.count("POST /api/mail/messages/bulk-delete"))

        vm.trash(b)
        assertEquals("""{"ids":["$b"]}""", routes.take("POST /api/mail/messages/bulk-delete").body.readUtf8())
        repo.hidden.await { it.isEmpty() }
        undo.hidden.await { it.isEmpty() }
        assertEquals(listOf(a), vm.state.await { it.rows.size == 1 }.rows.map { it.id })
    }

    private val todayId = "11111111-0000-4000-8000-000000000001"
    private val yesterdayId = "22222222-0000-4000-8000-000000000002"

    private fun threadMoved(id: String, ids: List<String>, moved: List<String>) =
        """{"threadId":"t-$id","folder":"INBOX","accountId":"$ACCOUNT_A","ids":${ids.json()},"moved":${moved.json()}}"""

    private fun List<String>.json() = joinToString(",", "[", "]") { "\"$it\"" }

    /** One mail per row (the default): the list, with rows that still carry a thread (kept from a grouped list). */
    private fun flatVm(): InboxViewModel {
        val flat = MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), network, mock.grouping(on = false))
        return InboxViewModel(flat, { NOON }, undo)
    }

    @Test
    fun `one mail per row, swipes act on that mail only, never on its conversation`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/bulk-archive", 200, """{"ok":true,"archived":["$todayId"],"noArchiveFolder":[]}""")
        routes.on("POST /api/mail/messages/bulk-delete", 200, """{"ok":true,"deleted":["$yesterdayId"],"failed":[]}""")
        val vm = flatVm()
        val rows = vm.state.await { it.rows.size == 2 }.rows
        // The reader opens the mail alone: no thread, no count.
        assertNull(rows[0].threadId)
        assertEquals(1, rows[0].count)

        vm.archive(todayId)
        assertEquals("""{"ids":["$todayId"]}""", routes.take("POST /api/mail/messages/bulk-archive").body.readUtf8())
        vm.trash(yesterdayId)
        assertEquals("""{"ids":["$yesterdayId"]}""", routes.take("POST /api/mail/messages/bulk-delete").body.readUtf8())
        repo.hidden.await { it.isEmpty() }
        undo.hidden.await { it.isEmpty() }
        assertEquals(0, routes.count("POST /api/mail/threads/archive"))
        assertEquals(0, routes.count("POST /api/mail/threads/trash"))
    }

    @Test
    fun `one mail per row, the selection's archive, delete and move send message ids only`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/bulk-archive", 200, """{"ok":true,"archived":["$todayId","$yesterdayId"],"noArchiveFolder":[]}""")
        val vm = flatVm()
        vm.state.await { it.rows.size == 2 }
        vm.select(todayId)
        vm.select(yesterdayId)
        vm.archiveSelection()
        assertEquals("""{"ids":["$todayId","$yesterdayId"]}""", routes.take("POST /api/mail/messages/bulk-archive").body.readUtf8())
        undo.hidden.await { it.isEmpty() }
        assertEquals(0, routes.count("POST /api/mail/threads/archive"))
    }

    @Test
    fun `one mail per row, the selection goes to the trash and moves by message id`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/bulk-delete", 200, """{"ok":true,"deleted":["$todayId"],"failed":[]}""")
        routes.on(
            "GET /api/accounts/$ACCOUNT_A/folders", 200,
            "[${folder(ACCOUNT_A, "INBOX", "INBOX")},${folder(ACCOUNT_A, "Archive", "Archive", "Archive")}]",
        )
        routes.on("POST /api/mail/messages/bulk-move", 200, """{"ok":true,"moved":["$yesterdayId"]}""")
        val vm = flatVm()
        vm.state.await { it.rows.size == 2 && it.accounts.isNotEmpty() }
        vm.select(todayId)
        vm.trashSelection()
        assertEquals("""{"ids":["$todayId"]}""", routes.take("POST /api/mail/messages/bulk-delete").body.readUtf8())

        vm.select(yesterdayId)
        vm.state.await { it.selection.size == 1 }
        vm.moveSelection()
        val picker = vm.state.await { it.movePicker?.sections?.isNotEmpty() == true }.movePicker!!
        vm.moveTo(picker.sections.single().targets.single())
        assertEquals("""{"ids":["$yesterdayId"],"folder":"Archive"}""", routes.take("POST /api/mail/messages/bulk-move").body.readUtf8())
        undo.hidden.await { it.isEmpty() }
        assertEquals(0, routes.count("POST /api/mail/threads/trash"))
    }

    @Test
    fun `a conversation is archived whole through archiveThreads, not as one mail`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/threads/archive", 200, """{"ok":true,"threads":[${threadMoved(todayId, listOf("a", "b", "c"), listOf("a", "b", "c"))}],"noArchiveFolder":[]}""")
        val vm = vm()
        vm.state.await { it.rows.size == 2 }
        vm.archive(todayId)
        assertEquals(
            """{"threads":[{"threadId":"t-$todayId","folder":"INBOX","accountId":"$ACCOUNT_A"}]}""",
            routes.take("POST /api/mail/threads/archive").body.readUtf8(),
        )
        repo.hidden.await { it.isEmpty() }
        undo.hidden.await { it.isEmpty() }
        assertEquals(listOf(yesterdayId), vm.state.await { it.rows.size == 1 }.rows.map { it.id })
        assertEquals(0, routes.count("POST /api/mail/messages/bulk-archive"))
    }

    @Test
    fun `a conversation that did not move whole comes back and says so`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/threads/archive", 200, """{"ok":true,"threads":[${threadMoved(todayId, listOf("a", "b", "c"), listOf("a"))}],"noArchiveFolder":[]}""")
        val vm = vm()
        vm.state.await { it.rows.size == 2 }
        vm.archive(todayId)
        routes.take("POST /api/mail/threads/archive")
        val s = vm.state.await { it.notice is Notice.Failed }
        assertEquals(MailAction.Archive, (s.notice as Notice.Failed).failure.action)
        assertEquals(listOf(todayId, yesterdayId), vm.state.await { it.rows.size == 2 }.rows.map { it.id })
    }

    @Test
    fun `a conversation goes to the trash whole through trashThreads, never a permanent delete, and Annuler sends nothing`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/threads/trash", 200, """{"ok":true,"threads":[${threadMoved(todayId, listOf("a", "b", "c"), listOf("a", "b", "c"))}]}""")
        routes.on("POST /api/mail/messages/bulk-delete", 200, """{"ok":true,"deleted":["$yesterdayId"],"failed":[]}""")
        val vm = vm()
        vm.state.await { it.rows.size == 2 }

        vm.trash(todayId)
        vm.state.await { it.rows.size == 1 }
        vm.undo()
        assertEquals(listOf(todayId, yesterdayId), vm.state.await { it.rows.size == 2 }.rows.map { it.id })
        Thread.sleep(500)
        assertEquals(0, routes.count("POST /api/mail/threads/trash"))

        // A conversation and a single mail together: each takes its own route.
        vm.select(todayId)
        vm.select(yesterdayId)
        vm.trashSelection()
        assertEquals("""{"ids":["$yesterdayId"]}""", routes.take("POST /api/mail/messages/bulk-delete").body.readUtf8())
        assertTrue(routes.take("POST /api/mail/threads/trash").body.readUtf8().contains("t-$todayId"))
        repo.hidden.await { it.isEmpty() }
        undo.hidden.await { it.isEmpty() }
        vm.state.await { it.rows.isEmpty() }
    }

    @Test
    fun `the Trash and Drafts list one row per mail, the other folders one per conversation`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(yesterday))
        routes.on(
            "GET /api/accounts/$ACCOUNT_A/folders", 200,
            "[${folder(ACCOUNT_A, "INBOX", "INBOX")},${folder(ACCOUNT_A, "Trash", "Trash", special = "Trash")},${folder(ACCOUNT_A, "Drafts", "Drafts", special = "Drafts")}]",
        )
        vm()
        routes.take("GET /api/mail/messages")
        for ((path, threaded) in listOf("Trash" to null, "Drafts" to null, "INBOX" to "true")) {
            repo.loadFirst(Mailbox.Folder(ACCOUNT_A, path))
            assertEquals(threaded, routes.take("GET /api/mail/messages").requestUrl!!.queryParameter("threaded"), path)
        }
    }

    @Test
    fun `long press selects, and the bar acts on every selected mail`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on("POST /api/mail/messages/bulk-read", 200, """{"ok":true,"updated":[]}""")
        routes.on("POST /api/mail/messages/bulk-star", 200, """{"ok":true,"updated":[]}""")
        val vm = vm()
        val (a, b) = vm.state.await { it.rows.size == 2 }.rows.map { it.id }
        vm.select(a)
        vm.select(b)
        val s = vm.state.await { it.selection.size == 2 }
        assertTrue(s.selectionHasUnread)
        vm.readSelection()
        assertEquals("""{"ids":["$a","$b"],"read":true}""", routes.take("POST /api/mail/messages/bulk-read").body.readUtf8())
        vm.state.await { !it.selecting }

        vm.select(b)
        vm.starSelection()
        assertEquals("""{"ids":["$b"],"starred":true}""", routes.take("POST /api/mail/messages/bulk-star").body.readUtf8())
        assertTrue(vm.state.await { it.rows[1].starred }.rows[1].starred)
        // Still starred once the answer is in (a refused write would have put it back and said so).
        Thread.sleep(200)
        assertTrue(vm.state.value.rows[1].starred)
        assertNull(vm.state.value.notice)
    }

    @Test
    fun `pull to refresh syncs, and says so when the server limit is reached`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today))
        routes.on("POST /api/mail/sync", 429, """{"error":"Too many sync requests, try again in a minute"}""")
        val vm = vm()
        vm.state.await { it.rows.isNotEmpty() }
        routes.take("GET /api/mail/messages")
        vm.refresh()
        assertEquals("{}", routes.take("POST /api/mail/sync").body.readUtf8())
        routes.take("GET /api/mail/messages")
        val s = vm.state.await { !it.refreshing && it.notice != null }
        assertEquals(Notice.SyncLimited, s.notice)
    }

    @Test
    fun `an unreachable server keeps the cached list and says so`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today))
        routes.on("GET /api/mail/messages", 503, """{"error":"down"}""")
        vm().state.await { it.rows.isNotEmpty() }
        // A new screen on the same cache: the rows are there at once, the failed read only adds the banner.
        val again = vm()
        assertEquals(1, again.state.value.rows.size)
        assertTrue(again.state.await { it.stale }.stale)
    }

    @Test
    fun `at start without the server, the list kept on the phone shows at once, without a next page`() = runBlocking<Unit> {
        val cache = MemoryMailCache()
        routes.on("GET /api/mail/messages", 200, list(today, yesterday, next = "c1"))
        routes.on("GET /api/mail/messages", 503, """{"error":"down"}""")
        MailRepository(mock.api(), mock.api(), mock.api(), cache, network, mock.grouping()).loadFirst(Mailbox.Unified)

        // The next start: a new repository (nothing in memory) on what the phone kept.
        val restarted = MailRepository(mock.api(), mock.api(), mock.api(), cache, network, mock.grouping())
        val vm = InboxViewModel(restarted, { NOON }, undo)
        val s = vm.state.await { it.rows.size == 2 && it.stale }
        assertEquals(listOf("11111111-0000-4000-8000-000000000001", "22222222-0000-4000-8000-000000000002"), s.rows.map { it.id })
        assertEquals("Camille Rochat", s.rows[0].sender)
        assertFalse(s.loading)
        assertTrue(s.endReached)
    }

    @Test
    fun `offline, an action is refused at once, nothing hidden or sent, and the toast says why`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        val shown = vm.state.await { it.rows.size == 2 }
        network.online.value = false

        vm.archive(shown.rows[0].id)
        val s = vm.state.await { it.notice != null }
        assertEquals(Notice.Failed(MailFailure(MailAction.Archive, FailReason.Offline, 1)), s.notice)
        assertEquals(2, s.rows.size)
        assertTrue(undo.hidden.value.isEmpty())
        assertNull(undo.toast.value)

        vm.toggleRead(shown.rows[1].id)
        vm.state.await { it.notice == Notice.Failed(MailFailure(MailAction.Unread, FailReason.Offline, 1)) }
        assertFalse(vm.state.value.rows[1].unread)

        Thread.sleep(500) // past the undo window
        assertEquals(0, routes.count("POST /api/mail/messages/bulk-archive"))
        assertEquals(0, routes.count("POST /api/mail/messages/bulk-read"))
    }

    @Test
    fun `the network back reads the list again`() = runBlocking<Unit> {
        network.online.value = false
        routes.on("GET /api/mail/messages", 200, list(yesterday))
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        vm.state.await { it.rows.size == 1 }
        network.online.value = true
        vm.state.await { it.rows.size == 2 }
    }

    @Test
    fun `the selection stays open with nothing chosen, and selects everything or nothing`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        val (a, b) = vm.state.await { it.rows.size == 2 }.rows.map { it.id }
        vm.select(a)
        vm.select(a)
        vm.state.await { it.selecting && it.selection.isEmpty() }
        vm.toggleSelectAll()
        assertEquals(setOf(a, b), vm.state.await { it.allSelected }.selection)
        vm.toggleSelectAll()
        assertTrue(vm.state.await { it.selection.isEmpty() }.selecting)
        vm.clearSelection()
        assertFalse(vm.state.await { !it.selecting }.selecting)
    }

    @Test
    fun `Tout marquer comme lu marks every inbox of the unified list, the rows at once`() = runBlocking<Unit> {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")},${account(ACCOUNT_B, "Hello", "hello@exemple.ch", "#2fd17c")}]")
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        // Read again once marked: the server's answer has them read.
        routes.on("GET /api/mail/messages", 200, list(row(today.id(), "2026-12-03T09:42:00.000Z", count = 3, read = true), yesterday))
        routes.on("POST /api/mail/mark-all-read", 200, """{"ok":true}""")
        repo.refreshAccounts() // the one-account answer of every test; the screen reads the two-account one
        val vm = vm()
        vm.state.await { it.rows.size == 2 && it.accounts.size == 2 }
        vm.askMarkAllRead()
        assertTrue(vm.state.await { it.confirmMarkAll }.canMarkAll)
        vm.confirmMarkAllRead()
        val bodies = setOf(routes.take("POST /api/mail/mark-all-read").body.readUtf8(), routes.take("POST /api/mail/mark-all-read").body.readUtf8())
        assertEquals(setOf("""{"accountId":"$ACCOUNT_A","folder":"INBOX"}""", """{"accountId":"$ACCOUNT_B","folder":"INBOX"}"""), bodies)
        assertFalse(vm.state.await { s -> s.rows.none { it.unread } }.confirmMarkAll)
    }

    @Test
    fun `back on the list, an account added in the settings joins the filters, a removed one leaves with its mailbox`() = runBlocking<Unit> {
        val a = account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")
        // After the answer of every test (one account): the second account added, then removed.
        routes.on("GET /api/accounts", 200, "[$a,${account(ACCOUNT_B, "Hello", "hello@exemple.ch", "#2fd17c")}]")
        routes.on("GET /api/accounts", 200, "[$a]")
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        vm.resumed() // the first showing
        vm.state.await { it.rows.size == 2 && it.accounts.size == 1 }
        kotlinx.coroutines.delay(300) // the read of the first showing is over: a new return is a new read
        vm.resumed()
        vm.state.await { it.accounts.size == 2 }
        vm.showAccount(ACCOUNT_B)
        vm.state.await { (it.title as? InboxTitle.Account)?.account?.id == ACCOUNT_B }
        kotlinx.coroutines.delay(300)
        vm.resumed()
        val s = vm.state.await { it.accounts.size == 1 && it.title == InboxTitle.Unified }
        assertEquals(InboxTitle.Unified, s.title)
        assertEquals(Mailbox.Unified, repo.current.value)
    }

    @Test
    fun `two ways back to the list at once make one read of the list and of the accounts`() = runBlocking<Unit> {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        vm.resumed() // the first showing
        vm.state.await { it.rows.size == 2 && it.accounts.size == 1 }
        val lists = routes.count("GET /api/mail/messages")
        val accounts = routes.count("GET /api/accounts")
        // The screen is shown again and the app comes to the front in the same breath.
        vm.resumed()
        vm.resumed()
        vm.state.await { it.rows.size == 2 }
        kotlinx.coroutines.delay(500)
        assertEquals(lists + 1, routes.count("GET /api/mail/messages"))
        assertEquals(accounts + 1, routes.count("GET /api/accounts"))
    }

    @Test
    fun `mails that arrive while the screen is away are counted until the top is seen`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        vm.resumed() // the first showing
        vm.state.await { it.rows.size == 2 }
        assertEquals(0, vm.state.value.newMails)
        // No screen is collecting or composed: the next read brings two mails above.
        val a = row("33333333-0000-4000-8000-000000000003", "2026-12-04T09:00:00.000Z")
        val b = row("44444444-0000-4000-8000-000000000004", "2026-12-04T10:00:00.000Z")
        routes.on("GET /api/mail/messages", 200, list(b, a, today, yesterday))
        // The answers queue: the next read still gets the first one, the one after it the new list.
        vm.resumed()
        kotlinx.coroutines.delay(300)
        vm.resumed()
        val s = vm.state.await { it.newMails == 2 }
        assertFalse(s.newMailsMore)
        // Only the user's seeing the top clears them.
        vm.topSeen()
        assertEquals(0, vm.state.await { it.newMails == 0 }.newMails)
    }

    @Test
    fun `a whole page of unknown mails is at least that many`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = vm()
        vm.resumed()
        vm.state.await { it.rows.size == 2 }
        val a = row("33333333-0000-4000-8000-000000000003", "2026-12-04T09:00:00.000Z")
        val b = row("44444444-0000-4000-8000-000000000004", "2026-12-04T10:00:00.000Z")
        routes.on("GET /api/mail/messages", 200, list(b, a))
        vm.resumed()
        kotlinx.coroutines.delay(300)
        vm.resumed()
        val s = vm.state.await { it.newMails > 0 }
        assertEquals(2, s.newMails)
        assertTrue(s.newMailsMore)
    }

    @Test
    fun `a label's list cannot be marked read whole`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today))
        repo.select(Mailbox.Label(LABEL_BILLS, "Factures"))
        val vm = vm()
        assertFalse(vm.state.await { it.rows.isNotEmpty() }.canMarkAll)
        vm.askMarkAllRead()
        assertFalse(vm.state.value.confirmMarkAll)
    }

    @Test
    fun `Déplacer lists the account's other folders and moves after the undo window`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        routes.on(
            "GET /api/accounts/$ACCOUNT_A/folders",
            200,
            "[${folder(ACCOUNT_A, "INBOX", "INBOX")},${folder(ACCOUNT_A, "Archive", "Archive", "Archive")},${folder(ACCOUNT_A, "Vieux", "Vieux", synced = false)}]",
        )
        routes.on("POST /api/mail/messages/bulk-move", 200, """{"ok":true,"moved":["${today.id()}"]}""")
        val vm = vm()
        vm.state.await { it.rows.size == 2 && it.accounts.isNotEmpty() }
        vm.select(today.id())
        vm.state.await { it.selection.size == 1 }
        vm.moveSelection()
        val picker = vm.state.await { it.movePicker?.sections?.isNotEmpty() == true }.movePicker!!
        // Not the inbox the list shows, not a folder left out of the sync; one account: no header.
        assertEquals(listOf("Archive"), picker.sections.single().targets.map { it.path })
        assertNull(picker.sections.single().header)
        vm.moveTo(picker.sections.single().targets.single())
        assertEquals(listOf(yesterday.id()), vm.state.await { it.rows.size == 1 }.rows.map { it.id })
        assertEquals("""{"ids":["${today.id()}"],"folder":"Archive"}""", routes.take("POST /api/mail/messages/bulk-move").body.readUtf8())
    }

    private fun mailId(n: Int) = "%08d-0000-4000-8000-00000000000a".format(n)

    /** Mail [n]: the higher, the older. */
    private fun nth(n: Int, id: String = mailId(n)) = row(id, NOON.minusHours(n.toLong()).toInstant().toString(), subject = "Sujet $n", read = true)

    private fun page(numbers: IntRange, next: String?) = list(*numbers.map { nth(it) }.toTypedArray(), next = next)

    /** A list read down to its third page, 150 rows. */
    private suspend fun threePages(): InboxViewModel {
        routes.on("GET /api/mail/messages", 200, page(1..50, "c1"))
        val vm = vm()
        vm.resumed()
        vm.state.await { it.rows.size == 50 && !it.loading }
        for ((n, next) in listOf(2 to "c2", 3 to "c3")) {
            routes.replace("GET /api/mail/messages", 200, page((n * 50 - 49)..(n * 50), next))
            vm.loadMore()
            vm.state.await { it.rows.size == n * 50 && !it.loadingMore }
        }
        return vm
    }

    @Test
    fun `back on the list its pages stay, a new mail on top, one gone from the first page gone`() = runBlocking<Unit> {
        val vm = threePages()
        val before = routes.count("GET /api/mail/messages")
        // 0 came, 7 was deleted on the web: the first page now ends at 50 again.
        routes.replace("GET /api/mail/messages", 200, list(*((0..50) - 7).map { nth(it) }.toTypedArray(), next = "fresh"))
        vm.resumed()
        val s = vm.state.await { it.newMails == 1 && it.rows.size == 150 }
        assertEquals(((0..150) - 7).map(::mailId), s.rows.map { it.id })
        assertFalse(s.endReached)
        // One request, as before; and the next page goes on from the last row, not from the first page.
        assertEquals(before + 1, routes.count("GET /api/mail/messages"))
        repeat(before + 1) { routes.take("GET /api/mail/messages") }
        vm.loadMore()
        assertEquals("c3", routes.take("GET /api/mail/messages").requestUrl!!.queryParameter("cursor"))
    }

    @Test
    fun `the count of the new mails is never told before their rows`() = runBlocking<Unit> {
        val vm = threePages()
        val states = java.util.concurrent.CopyOnWriteArrayList<InboxUiState>()
        val watching = launch(Dispatchers.Unconfined) { vm.state.collect { states += it } }
        routes.replace("GET /api/mail/messages", 200, page(0..49, "fresh"))
        vm.resumed()
        vm.state.await { it.newMails == 1 }
        watching.cancel()
        assertTrue(states.filter { it.newMails > 0 }.all { it.rows.first().id == mailId(0) })
    }

    @Test
    fun `a pull starts the list again from its first page`() = runBlocking<Unit> {
        val vm = threePages()
        routes.on("POST /api/mail/sync", 200, """{"ok":true}""")
        routes.replace("GET /api/mail/messages", 200, page(1..50, "c1"))
        vm.refresh()
        assertEquals(50, vm.state.await { it.rows.size == 50 }.rows.size)
    }

    @Test
    fun `what the reader did to a mail far down shows on the list, which does not read that page again`() = runBlocking<Unit> {
        val vm = threePages()
        repo.goneInReader(listOf(mailId(120)))
        repo.changedInReader(mailId(130), read = false, starred = true)
        routes.replace("GET /api/mail/messages", 200, page(1..50, "c1"))
        vm.resumed()
        val s = vm.state.await { it.rows.size == 149 && it.rows.any { r -> r.starred } }
        assertTrue(s.rows.none { it.id == mailId(120) })
        assertTrue(s.rows.single { it.starred }.let { it.id == mailId(130) && it.unread })
    }

    private val news = MutableSharedFlow<MailNews>(extraBufferCapacity = 64)
    private val pushed = PushedMail()

    /** The list on screen, following the socket and the pushes. */
    private suspend fun CoroutineScope.followed(gapMs: Long = 0): Pair<InboxViewModel, Job> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val vm = InboxViewModel(repo, { NOON }, undo, live = object : LiveMail { override fun news() = news }, pushed = pushed)
        vm.liveGapMs = gapMs
        vm.resumed()
        vm.state.await { it.rows.size == 2 && !it.loading && it.accounts.isNotEmpty() }
        val job = launch { vm.follow() }
        news.subscriptionCount.await { it == 1 }
        return vm to job
    }

    private fun arrived(vararg ids: String, folder: String = "INBOX", account: String = ACCOUNT_A, all: Boolean = true) =
        MailNews.Arrived(account, folder, ids.toList(), all)

    @Test
    fun `new mail told by the socket comes on the open list with one read, the push for it asks nothing`() = runBlocking<Unit> {
        val (vm, job) = followed()
        val reads = routes.count("GET /api/mail/messages")
        routes.replace("GET /api/mail/messages", 200, list(nth(0), today, yesterday))
        news.emit(arrived(mailId(0)))
        assertEquals(mailId(0), vm.state.await { it.rows.size == 3 && it.newMails == 1 }.rows[0].id)
        pushed.tell(arrived(mailId(0)))
        kotlinx.coroutines.delay(300)
        assertEquals(reads + 1, routes.count("GET /api/mail/messages"))
        // Nothing was synced for it, and the accounts were not read again.
        assertEquals(0, routes.count("POST /api/mail/sync"))
        assertEquals(1, routes.count("GET /api/accounts"))
        job.cancel()
    }

    @Test
    fun `a push alone does it too, when the socket is down`() = runBlocking<Unit> {
        val (vm, job) = followed()
        routes.replace("GET /api/mail/messages", 200, list(nth(0), today, yesterday))
        pushed.tell(arrived(mailId(0)))
        vm.state.await { it.rows.size == 3 }
        job.cancel()
    }

    @Test
    fun `a quiet list asks nothing, nor for mail of another folder, nor once the list has left`() = runBlocking<Unit> {
        val (_, job) = followed()
        val reads = routes.count("GET /api/mail/messages")
        // The socket opened just after the list was read.
        news.emit(MailNews.Connected)
        news.emit(arrived("x", folder = "Archive"))
        news.emit(arrived(today.id()))
        kotlinx.coroutines.delay(400)
        assertEquals(reads, routes.count("GET /api/mail/messages"))
        job.cancelAndJoin()
        news.emit(arrived("y"))
        kotlinx.coroutines.delay(200)
        assertEquals(reads, routes.count("GET /api/mail/messages"))
    }

    @Test
    fun `a burst of new mail is two reads, not one each`() = runBlocking<Unit> {
        val (_, job) = followed(gapMs = 400)
        val reads = routes.count("GET /api/mail/messages")
        repeat(30) {
            news.emit(arrived("new-$it", all = false))
            kotlinx.coroutines.delay(5)
        }
        kotlinx.coroutines.delay(1_200)
        assertEquals(reads + 2, routes.count("GET /api/mail/messages"))
        job.cancel()
    }

    @Test
    fun `the erase of a sign-out takes the pictures too`(@org.junit.jupiter.api.io.TempDir tmp: java.io.File) = runBlocking<Unit> {
        val pictures = PictureCache(tmp)
        val calls = pictures.over(PlimailHttp.client(mock.current))
        mock.server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest) =
                okhttp3.mockwebserver.MockResponse().setHeader("Content-Type", "image/png").setHeader("Cache-Control", "private, max-age=86400").setBody("a photo")
        }
        fun photo() = tmp.walk().any { it.isFile && it.readText(Charsets.ISO_8859_1) == "a photo" }
        calls.newCall(okhttp3.Request.Builder().url("http://plimail.invalid/api/chat/photos/u1").build()).execute().use { it.body!!.bytes() }
        assertTrue(photo())
        MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), network, mock.grouping(), pictures = pictures).clear()
        assertFalse(photo())
    }

    @Test
    fun `the rows are built away from the main thread`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(today, yesterday))
        val threads = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        val vm = InboxViewModel(repo, { NOON.also { threads += Thread.currentThread().name } }, undo)
        // The first frame, on the empty list, is the only one made here.
        vm.state.await { it.rows.size == 2 }
        threads.clear()
        vm.toggleStar(vm.state.value.rows[0].id)
        vm.state.await { it.rows[0].starred }
        assertTrue(threads.isNotEmpty() && threads.all { it.startsWith("DefaultDispatcher") }, threads.toString())
    }
}
