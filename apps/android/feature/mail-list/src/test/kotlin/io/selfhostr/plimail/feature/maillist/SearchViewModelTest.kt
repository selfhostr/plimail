package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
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

    private fun vm() = SearchViewModel(SearchRepository(mock.api()), { NOON })

    @AfterEach
    fun close() = mock.close()

    private fun hit(id: String, subject: String = "Facture de décembre") =
        """{"id":"$id","uid":"1","folder":"INBOX","message_id":"<$id@x>","subject":"$subject","from_name":"Camille Rochat",
  "from_email":"c@exemple.ch","to_addresses":[],"cc_addresses":null,"reply_to":null,"in_reply_to":null,
  "thread_references":null,"date":"2026-12-02T08:00:00.000Z","snippet":"Ci-joint la facture.","is_read":true,
  "is_starred":false,"has_attachments":true,"account_id":"$ACCOUNT_A","account_name":"Noé",
  "account_email":"noe@exemple.ch","account_color":"#7da9ff","delivery_addresses":null,"thread_id":null}"""

    @Test
    fun `typing searches every account after a pause and draws the hits`() = runBlocking<Unit> {
        routes.on("GET /api/search", 200, """{"messages":[${hit("11111111-0000-4000-8000-000000000001")}],"query":"facture"}""")
        val vm = vm()
        vm.onQuery("fa")
        vm.onQuery("facture")
        // Virtual time: the pause of typing ends here, not before.
        assertEquals(0, routes.count("GET /api/search"))
        main.dispatcher.scheduler.advanceTimeBy(400)
        val s = vm.state.await { it.searched }
        // The first text was replaced before its pause ended: one request only.
        assertEquals(1, routes.count("GET /api/search"))
        assertEquals("facture", routes.take("GET /api/search").requestUrl!!.queryParameter("q"))
        assertEquals(1, s.results.size)
        assertEquals("Facture de décembre", s.results[0].subject)
        assertTrue(s.results[0].attachments)
    }

    @Test
    fun `one letter does not search`() = runBlocking<Unit> {
        val vm = vm()
        vm.onQuery("f")
        vm.submit()
        assertFalse(vm.state.value.loading)
        assertFalse(vm.state.value.searched)
        assertEquals(0, routes.count("GET /api/search"))
    }

    @Test
    fun `a failed search says so instead of showing no result`() = runBlocking<Unit> {
        routes.on("GET /api/search", 503, """{"error":"Search is busy"}""")
        val vm = vm()
        vm.onQuery("facture")
        vm.submit()
        val s = vm.state.await { it.failed }
        assertFalse(s.searched)
        assertTrue(s.results.isEmpty())
    }

    @Test
    fun `a full page asks for the next one by offset`() = runBlocking<Unit> {
        val page = (1..30).joinToString(",") { hit("11111111-0000-4000-8000-%012d".format(it)) }
        val more = hit("22222222-0000-4000-8000-000000000001", "Suite")
        routes.on("GET /api/search", 200, """{"messages":[$page],"query":"facture"}""")
        routes.on("GET /api/search", 200, """{"messages":[$more],"query":"facture"}""")
        val vm = vm()
        vm.onQuery("facture")
        vm.submit()
        vm.state.await { it.searched && !it.endReached }
        routes.take("GET /api/search")
        vm.loadMore()
        val s = vm.state.await { it.results.size == 31 }
        assertEquals("30", routes.take("GET /api/search").requestUrl!!.queryParameter("offset"))
        assertTrue(s.endReached)
    }
}
