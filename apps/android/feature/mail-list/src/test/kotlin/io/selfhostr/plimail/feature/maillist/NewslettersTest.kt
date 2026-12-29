package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.api.models.MailFolder
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MemoryMailCache
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.NewsSender
import io.selfhostr.plimail.feature.maillist.data.NewslettersRepository
import io.selfhostr.plimail.feature.maillist.data.PromotionsRepository
import io.selfhostr.plimail.feature.maillist.data.kind
import io.selfhostr.plimail.feature.maillist.data.sortedForDisplay
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private const val MAIL_1 = "11111111-1111-4111-8111-111111111111"
private const val OLD_1 = "22222222-2222-4222-8222-222222222222"

private fun sender(name: String, method: String = "one-click", state: String = "null", extra: String = "") =
    """{"accountId":"$ACCOUNT_A","address":"${name.lowercase()}@exemple.ch","name":"$name","count":6,"read":1,
    "lastAt":"2026-12-01T10:00:00.000Z","lastMessageId":"$MAIL_1","method":"$method","site":"desabo.exemple.ch","doubtful":false,
    "unchecked":false,"recipients":["noe@exemple.ch"],"state":$state,"stateAt":null,"writesAgain":null,"blocked":false$extra}"""

private fun newsletters(vararg senders: String) = """{"senders":[${senders.joinToString(",")}],"truncated":false}"""

private fun promoState(mode: String, unread: Int = 2) =
    """{"accounts":[{"accountId":"$ACCOUNT_A","mode":"$mode","available":true,"reason":null,"folder":"Promotions","folderMissing":false,
    "unread":$unread,"total":5,"filed":3,"trial":0}],"unread":$unread,"total":5}"""

class NewslettersTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_test")
    private val routes = Routes(mock)
    private val network = TestNetwork()
    private val cache = MemoryMailCache()
    private val promotions = PromotionsRepository(mock.api(), cache)
    private val news = NewslettersRepository(mock.api(), mock.api(), cache)
    private val repo = MailRepository(mock.api(), mock.api(), mock.api(), cache, network, mock.grouping(), promotions = promotions, newsletters = news)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val undo = UndoCenter(scope, windowMs = 50)

    @AfterEach
    fun close() {
        scope.cancel()
        mock.close()
    }

    private fun accounts() {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on("GET /api/accounts/$ACCOUNT_A/folders", 200, "[${folder(ACCOUNT_A, "INBOX", "INBOX")}]")
    }

    private fun vm() = NewslettersViewModel(news, repo, { NOON }, undo).also { it.refresh() }

    @Test
    fun `an older server has neither page, and nothing shows`() = runBlocking<Unit> {
        accounts()
        val boxes = MailboxesViewModel(repo, promotions, news)
        val s = boxes.state.await { !it.loading && it.sections.none { a -> a.loading } }
        // Both routes answered 404: waited for before saying that nothing shows.
        withTimeout(5_000) { news.missing.first { it } }
        assertEquals(false, s.newsletters)
    }

    @Test
    fun `newsletters have their entry, a promotions folder has the megaphone after the special folders`() = runBlocking<Unit> {
        accounts()
        routes.on("GET /api/mail/newsletters", 200, newsletters(sender("Lumen")))
        val boxes = MailboxesViewModel(repo, promotions, news)
        assertTrue(boxes.state.await { it.newsletters }.newsletters)
    }

    @Test
    fun `a promotions folder is told from the others by its name, in any case and under INBOX`() {
        fun of(path: String, delimiter: String = "/") =
            PlimailHttp.json.decodeFromString(MailFolder.serializer(), folder(ACCOUNT_A, path, path)).copy(delimiter = delimiter)
        assertEquals(FolderKind.Other("promotions", promotions = true), of("promotions").kind())
        assertEquals(FolderKind.Other("INBOX.Promotions", promotions = true), of("INBOX.Promotions", ".").kind())
        assertEquals(FolderKind.Other("Work/Promotions"), of("Work/Promotions").kind())
        assertEquals(listOf("INBOX", "Promotions", "Alpha"), listOf(of("Alpha"), of("Promotions"), of("INBOX")).sortedForDisplay().map { it.path })
    }

    @Test
    fun `asked first, then one request, and the old mails move after the undo window`() = runBlocking<Unit> {
        accounts()
        routes.on("GET /api/mail/newsletters", 200, newsletters(sender("Lumen")))
        routes.on("POST /api/mail/messages/$MAIL_1/unsubscribe", 200, """{"ok":true,"type":"one-click"}""")
        routes.on("GET /api/mail/newsletters/messages", 200, """{"ids":["$OLD_1"]}""")
        routes.on("GET /api/mail/newsletters/messages", 200, """{"ids":[]}""")
        routes.on("POST /api/mail/messages/bulk-delete", 200, """{"ok":true,"failed":[]}""")
        val vm = vm()
        val lumen = vm.state.await { it.senders.isNotEmpty() }.senders.first()
        vm.ask(lumen)
        assertEquals(OldMails.Keep, vm.state.await { it.asked != null }.old)
        vm.choose(OldMails.Trash)
        vm.leave()
        assertNotNull(routes.take("POST /api/mail/messages/$MAIL_1/unsubscribe"))
        assertEquals("trash", routes.take("GET /api/mail/newsletters/messages").requestUrl!!.queryParameter("to"))
        assertTrue(routes.take("POST /api/mail/messages/bulk-delete").body.readUtf8().contains(OLD_1))
    }

    @Test
    fun `a page is opened for https only, a mail is handed to the composer with the receiving address`() = runBlocking<Unit> {
        accounts()
        routes.on("GET /api/mail/newsletters", 200, newsletters(sender("Lumen", method = "mail")))
        routes.on("POST /api/mail/messages/$MAIL_1/unsubscribe", 200, """{"ok":true,"type":"url","url":"http://exemple.ch/x","mailto":null}""")
        routes.on("POST /api/mail/messages/$MAIL_1/unsubscribe", 200, """{"ok":true,"type":"mailto","url":null,"mailto":"mailto:stop@exemple.ch?subject=stop"}""")
        val vm = vm()
        val lumen = vm.state.await { it.senders.isNotEmpty() }.senders.first()
        vm.again(lumen)
        assertEquals("1", routes.take("POST /api/mail/messages/$MAIL_1/unsubscribe").requestUrl!!.queryParameter("manual"))
        vm.state.await { it.busy.isEmpty() }
        vm.again(lumen)
        val event = withTimeout(5_000) { vm.events.first() }
        assertEquals(NewsEvent.PrepareMail("mailto:stop@exemple.ch?subject=stop", ACCOUNT_A, listOf("noe@exemple.ch")), event)
    }

    @Test
    fun `offline the last list stays and nothing is asked`() = runBlocking<Unit> {
        accounts()
        routes.on("GET /api/mail/newsletters", 200, newsletters(sender("Lumen")))
        val vm = vm()
        val lumen = vm.state.await { it.senders.isNotEmpty() }.senders.first()
        network.online.value = false
        vm.state.await { it.offline }
        vm.ask(lumen)
        vm.askBlock(lumen)
        assertNull(vm.state.value.asked)
        assertNull(vm.state.value.blocking)
        assertEquals(1, vm.state.value.senders.size)
    }

    @Test
    fun `the sections and the rate`() {
        fun of(state: String? = null, writesAgain: Int? = null, doubtful: Boolean = false, blocked: Boolean = false) =
            sectionOf(NewsSender("a", "x@y.ch", "X", 1, method = "page", state = state, writesAgain = writesAgain, doubtful = doubtful, blocked = blocked))
        assertEquals(NewsSection.Subscriptions, of())
        assertEquals(NewsSection.Watch, of(state = "page"))
        assertEquals(NewsSection.Watch, of(state = "done", writesAgain = 12))
        assertEquals(NewsSection.Watch, of(doubtful = true))
        assertEquals(NewsSection.Left, of(state = "done"))
        assertEquals(NewsSection.Left, of(writesAgain = 12, blocked = true))
        assertEquals(NewsRate.PerDay(1), rateOf(90))
        assertEquals(NewsRate.PerWeek(4), rateOf(52))
        assertEquals(NewsRate.PerMonth(2), rateOf(6))
    }

    @Test
    fun `sign-out forgets both`() = runBlocking<Unit> {
        routes.on("GET /api/promotions", 200, promoState("on"))
        routes.on("GET /api/mail/newsletters", 200, newsletters(sender("Lumen")))
        promotions.refresh()
        news.refresh()
        assertNotNull(promotions.state.value)
        assertNotNull(news.list.value)
        repo.clear()
        assertNull(promotions.state.value)
        assertNull(news.list.value)
    }
}
