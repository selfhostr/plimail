package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.core.database.CachedRow
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.MemoryMailCache
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.SearchRepository
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

@OptIn(ExperimentalCoroutinesApi::class)
class SearchViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_test")
    private val routes = Routes(mock)

    private val cache = MemoryMailCache()
    private val repo = MailRepository(mock.api(), mock.api(), mock.api(), cache, TestNetwork(), mock.grouping())
    private val kept = object : RecentSearches {
        var list = listOf("loyer")
        override fun load() = list
        override fun save(list: List<String>) {
            this.list = list
        }
    }

    private fun vm() = SearchViewModel(SearchRepository(mock.api()), repo, { NOON }, kept)

    @AfterEach
    fun close() = mock.close()

    private fun hit(id: String, subject: String = "Facture de décembre") =
        """{"id":"$id","uid":"1","folder":"INBOX","message_id":"<$id@x>","subject":"$subject","from_name":"Camille Rochat",
  "from_email":"c@exemple.ch","to_addresses":[],"cc_addresses":null,"reply_to":null,"in_reply_to":null,
  "thread_references":null,"date":"2026-12-02T08:00:00.000Z","snippet":"Ci-joint la facture.","is_read":true,
  "is_starred":false,"has_attachments":true,"account_id":"$ACCOUNT_A","account_name":"Noé",
  "account_email":"noe@exemple.ch","account_color":"#7da9ff","delivery_addresses":null,"thread_id":null}"""

    @Test
    fun `typing searches what the list shows after a pause and draws the hits`() = runBlocking<Unit> {
        routes.on("GET /api/search", 200, """{"messages":[${hit("11111111-0000-4000-8000-000000000001")}],"query":"facture"}""")
        val vm = vm()
        vm.onQuery("fa")
        vm.onQuery("facture")
        // Virtual time: the pause of typing ends here, not before.
        assertEquals(0, routes.count("GET /api/search"))
        main.dispatcher.scheduler.advanceTimeBy(400)
        val s = vm.state.await { it.results.isNotEmpty() }
        // The first text was replaced before its pause ended: one request only, over every account.
        assertEquals(1, routes.count("GET /api/search"))
        val url = routes.take("GET /api/search").requestUrl!!
        assertEquals("facture", url.queryParameter("q"))
        assertEquals(null, url.queryParameter("accountId"))
        assertEquals(null, url.queryParameter("folder"))
        assertEquals("Facture de décembre", s.results[0].subject)
        assertTrue(s.results[0].attachments)
        assertTrue(s.typed)
    }

    @Test
    fun `everything is searched by default, Dans narrows to the account or the folder shown`() = runBlocking<Unit> {
        routes.on("GET /api/search", 200, """{"messages":[],"query":"facture"}""")
        repo.select(Mailbox.Folder(ACCOUNT_A, "Archive"))
        val vm = vm()
        assertEquals(listOf(SearchIn.Folder, SearchIn.Account, SearchIn.All), vm.state.value.withinOptions)
        vm.onQuery("facture")
        main.dispatcher.scheduler.advanceTimeBy(400)
        val all = routes.take("GET /api/search").requestUrl!!
        assertEquals(null, all.queryParameter("accountId"))
        assertEquals(null, all.queryParameter("folder"))

        vm.setWithin(SearchIn.Account)
        main.dispatcher.scheduler.advanceTimeBy(400)
        val account = routes.take("GET /api/search").requestUrl!!
        assertEquals(ACCOUNT_A, account.queryParameter("accountId"))
        assertEquals(null, account.queryParameter("folder"))

        vm.setWithin(SearchIn.Folder)
        main.dispatcher.scheduler.advanceTimeBy(400)
        val folder = routes.take("GET /api/search").requestUrl!!
        assertEquals(ACCOUNT_A, folder.queryParameter("accountId"))
        assertEquals("Archive", folder.queryParameter("folder"))
        assertEquals(SearchIn.Folder, vm.state.await { it.within == SearchIn.Folder }.within)
    }

    @Test
    fun `the chips narrow the answers`() = runBlocking<Unit> {
        val unread = hit("11111111-0000-4000-8000-000000000001").replace("\"is_read\":true", "\"is_read\":false").replace("\"has_attachments\":true", "\"has_attachments\":false")
        routes.on("GET /api/search", 200, """{"messages":[$unread,${hit("11111111-0000-4000-8000-000000000002")}],"query":"facture"}""")
        val vm = vm()
        vm.onQuery("facture")
        main.dispatcher.scheduler.advanceTimeBy(400)
        vm.state.await { it.results.size == 2 }
        vm.setFilter(SearchFilter.Unread)
        assertEquals(listOf("11111111-0000-4000-8000-000000000001"), vm.state.await { it.results.size == 1 }.results.map { it.id })
        vm.setFilter(SearchFilter.Attachments)
        assertEquals(listOf("11111111-0000-4000-8000-000000000002"), vm.state.await { it.results.firstOrNull()?.attachments == true }.results.map { it.id })
        vm.setFilter(SearchFilter.Account(ACCOUNT_B))
        assertTrue(vm.state.await { it.results.isEmpty() }.results.isEmpty())
    }

    @Test
    fun `one letter does not search, and the recent searches are kept newest first`() = runBlocking<Unit> {
        val vm = vm()
        assertEquals(listOf("loyer"), vm.state.value.recents)
        vm.onQuery("f")
        vm.remember()
        main.dispatcher.scheduler.advanceTimeBy(400)
        assertFalse(vm.state.value.typed)
        assertEquals(0, routes.count("GET /api/search"))
        vm.onQuery("Facture ")
        vm.remember()
        assertEquals(listOf("Facture", "loyer"), vm.state.await { it.recents.size == 2 }.recents)
        assertEquals(listOf("Facture", "loyer"), kept.list)
        assertEquals(listOf("LOYER", "Facture"), remembered(listOf("Facture", "loyer"), "LOYER"))
        assertEquals(8, remembered((1..10).map { "mot $it" }, "neuf").size)
    }

    @Test
    fun `a refused search says so and keeps the loaded list's matches`() = runBlocking<Unit> {
        routes.on("GET /api/mail/messages", 200, list(row("11111111-0000-4000-8000-000000000009", "2026-12-03T09:42:00.000Z", subject = "Facture du loyer")))
        repo.loadFirst(Mailbox.Unified)
        routes.on("GET /api/search", 429, """{"error":"Too many searches"}""")
        val vm = vm()
        vm.onQuery("loyer")
        assertEquals(listOf("Facture du loyer"), vm.state.await { it.results.isNotEmpty() }.results.map { it.subject })
        main.dispatcher.scheduler.advanceTimeBy(400)
        assertEquals(SearchNotice.TooMany, vm.state.await { it.notice != null }.notice)
        assertEquals(1, vm.state.value.results.size)
    }

    @Test
    fun `a server that does not answer leaves the kept mail to search, and it is said`() = runBlocking<Unit> {
        val id = "11111111-0000-4000-8000-000000000008"
        cache.putMessage(id, ACCOUNT_A, "{}", CachedRow(id = id, accountId = ACCOUNT_A, folder = "INBOX", subject = "Carte d'embarquement", date = "2026-12-03T06:00:00.000Z"))
        routes.on("GET /api/search", 200, "<html>Wi-Fi</html>")
        val vm = vm()
        vm.onQuery("embarquement")
        main.dispatcher.scheduler.advanceTimeBy(400)
        val s = vm.state.await { it.fromPhone && it.results.isNotEmpty() }
        assertEquals(listOf(id), s.results.map { it.id })
        assertEquals(null, s.notice)
        // The server is back: its answer, and nothing said.
        vm.onQuery("")
        // The words and the notice are two flows: the state may be told of the first before the second.
        vm.state.await { !it.typed && !it.fromPhone }
    }

    @Test
    fun `a result found to be gone, or starred, follows without another search`() = runBlocking<Unit> {
        val one = "11111111-0000-4000-8000-000000000001"
        val two = "22222222-0000-4000-8000-000000000002"
        routes.on("GET /api/search", 200, """{"messages":[${hit(one)},${hit(two)}],"query":"facture"}""")
        val vm = vm()
        vm.onQuery("facture")
        main.dispatcher.scheduler.advanceTimeBy(400)
        vm.state.await { it.results.size == 2 }
        repo.changedInReader(two, starred = true)
        repo.goneInReader(listOf(one))
        val s = vm.state.await { it.results.size == 1 && it.results[0].starred }
        assertEquals(two, s.results[0].id)
        assertEquals(1, routes.count("GET /api/search"))
    }
}
