package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.core.network.LiveMail
import io.selfhostr.plimail.core.network.MailNews
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MemoryMailCache
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.toCached
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.util.concurrent.CopyOnWriteArrayList

/** Mail that leaves the folder on another device, on a list read down to its third page. */
class GhostRowsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_test")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val network = TestNetwork()
    private val cache = MemoryMailCache()
    private val undo = UndoCenter(scope, windowMs = 300)
    private val news = MutableSharedFlow<MailNews>(extraBufferCapacity = 64)

    /** The folder as the server has it: the higher the number, the older the mail. */
    private val folder = CopyOnWriteArrayList((1..200).toList())
    private val read = CopyOnWriteArrayList<Int>()

    /** Where each list request started: null for the first page, else the last mail of the page before. */
    private val asked = CopyOnWriteArrayList<Int?>()

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val url = request.requestUrl!!
                val body = when (url.encodedPath) {
                    "/api/accounts" -> "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]"
                    "/api/mail/messages" -> {
                        val after = url.queryParameter("cursor")?.toInt()
                        asked += after
                        val mails = folder.sorted()
                        val rest = mails.filter { after == null || it > after }
                        val page = rest.take(50)
                        """{"messages":[${page.joinToString(",") { mail(it) }}],"total":${mails.size},"nextCursor":${if (rest.size > 50) "\"${page.last()}\"" else "null"}}"""
                    }
                    else -> return MockResponse().setResponseCode(404).setHeader("Content-Type", "application/json").setBody("""{"error":"Not found"}""")
                }
                return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
            }
        }
    }

    private fun id(n: Int) = "%08d-0000-4000-8000-00000000000a".format(n)

    private fun mail(n: Int) = row(id(n), NOON.minusHours(n.toLong()).toInstant().toString(), subject = "Sujet $n", read = n !in unread)

    private val unread get() = (1..200).toSet() - read.toSet() - (1..200).filter { it % 2 == 0 }.toSet()

    @AfterEach
    fun close() {
        scope.cancel()
        mock.close()
    }

    private val following = ArrayList<Job>()

    /** The list, three pages of it read, then left. */
    private suspend fun list(grouped: Boolean = false): Pair<MailRepository, InboxViewModel> {
        val repo = MailRepository(mock.api(), mock.api(), mock.api(), cache, network, mock.grouping(on = grouped))
        val vm = InboxViewModel(repo, { NOON }, undo, live = object : LiveMail { override fun news() = news })
        vm.liveGapMs = 0
        vm.changeGapMs = 0
        vm.resumed()
        vm.state.await { it.rows.size == 50 && !it.loading && it.accounts.isNotEmpty() }
        for (n in listOf(100, 150)) {
            vm.loadMore()
            vm.state.await { it.rows.size == n && !it.loadingMore }
        }
        asked.clear()
        return repo to vm
    }

    /** Back on the list, at the rows [seen]. */
    private suspend fun CoroutineScope.back(vm: InboxViewModel, seen: IntRange) {
        vm.shown(id(seen.first), id(seen.last))
        following += launch { vm.follow() }
        vm.resumed()
    }

    private fun InboxViewModel.numbers() = state.value.rows.map { it.id.take(8).toInt() }

    /** Until nothing more is asked for a while, whatever the machine does. */
    private suspend fun quiet() {
        var seen = -1
        while (seen != asked.size) {
            seen = asked.size
            delay(400)
        }
    }

    private fun leave() = following.forEach { it.cancel() }

    @Test
    fun `a mail of the third page deleted elsewhere is gone on the way back, the others stay in place`() = runBlocking<Unit> {
        val (_, vm) = list()
        folder -= 120
        back(vm, 120..130)
        vm.state.await { s -> s.rows.none { it.id == id(120) } }
        quiet()
        // The page read again has its fifty mails: one more at the end.
        assertEquals(((1..151) - 120).toList(), vm.numbers())
        // The first page as before, and the one on screen: the server's count agrees again, the second is not read.
        assertEquals(listOf(null, 100), asked.toList())
        assertFalse(vm.state.value.endReached)
        leave()
    }

    @Test
    fun `from the top, the server's count tells that one is missing, and the reading stops when it is found`() = runBlocking<Unit> {
        val (_, vm) = list()
        folder -= 70
        back(vm, 1..10)
        vm.state.await { s -> s.rows.none { it.id == id(70) } }
        quiet()
        assertEquals(listOf(null, 50), asked.toList())
        assertEquals(((1..150) - 70).toList(), vm.numbers())
        leave()
    }

    @Test
    fun `nothing changed, nothing more is asked than the first page, and the page on screen when it is another`() = runBlocking<Unit> {
        val (_, vm) = list()
        back(vm, 1..10)
        quiet()
        assertEquals(listOf<Int?>(null), asked.toList())
        // Scrolled down: the third page is read when it comes, once.
        vm.shown(id(120), id(130))
        quiet()
        vm.shown(id(118), id(128))
        quiet()
        assertEquals(listOf(null, 100), asked.toList())
        // Near its top, the page above is read too, before it shows.
        vm.shown(id(108), id(118))
        quiet()
        assertEquals(listOf(null, 100, 50), asked.toList())
        assertEquals((1..150).toList(), vm.numbers())
        leave()
    }

    @Test
    fun `mails that came and mails that left at once, every page is right in the end, each read once`() = runBlocking<Unit> {
        val (_, vm) = list()
        folder.removeAll(listOf(3, 60, 61, 110, 149))
        folder += 0
        back(vm, 80..90)
        vm.state.await { s -> s.rows.none { it.id in listOf(3, 60, 61, 110, 149).map(::id) } && s.rows.first().id == id(0) }
        quiet()
        assertEquals((0..vm.numbers().last()) - listOf(3, 60, 61, 110, 149), vm.numbers())
        assertTrue(vm.numbers().last() >= 150)
        assertTrue(asked.size <= 4, "$asked")
        leave()
    }

    @Test
    fun `a list nobody looks at reads nothing further down, nor does one without a network`() = runBlocking<Unit> {
        val (_, vm) = list()
        folder -= 120
        vm.shown(id(120), id(130))
        vm.resumed()
        quiet()
        assertEquals(listOf<Int?>(null), asked.toList())
        network.online.value = false
        following += launch { vm.follow() }
        quiet()
        assertEquals(1, asked.size)
        // Back: the network's own read of the first page, then the page on screen.
        network.online.value = true
        vm.state.await { s -> s.rows.none { it.id == id(120) } }
        leave()
    }

    @Test
    fun `no row leaves under a finger`() = runBlocking<Unit> {
        val (_, vm) = list()
        folder -= 120
        vm.touched(true)
        back(vm, 120..130)
        quiet()
        assertEquals((1..150).toList(), vm.numbers())
        vm.touched(false)
        vm.state.await { s -> s.rows.none { it.id == id(120) } }
        leave()
    }

    @Test
    fun `told by the server while the list is open, once for a burst, and not for what was done here`() = runBlocking<Unit> {
        val (repo, vm) = list()
        vm.shown(id(120), id(130))
        following += launch { vm.follow() }
        news.subscriptionCount.await { it == 1 }
        folder -= 120
        repeat(20) { news.emit(MailNews.Changed(ACCOUNT_A)) }
        vm.state.await { s -> s.rows.none { it.id == id(120) } }
        quiet()
        assertEquals(listOf(null, 100), asked.toList())
        // Another account, then the echo of a mail this phone moved.
        news.emit(MailNews.Changed(ACCOUNT_B.replace('b', 'c')))
        repo.goneInReader(listOf(id(119)))
        folder -= 119
        news.emit(MailNews.Changed(ACCOUNT_A))
        delay(1_300)
        quiet()
        assertEquals(2, asked.size)
        leave()
    }

    @Test
    fun `read or starred elsewhere shows on the row without a request`() = runBlocking<Unit> {
        val (_, vm) = list()
        vm.shown(id(120), id(130))
        following += launch { vm.follow() }
        news.subscriptionCount.await { it == 1 }
        assertTrue(vm.state.value.rows[120].unread)
        news.emit(MailNews.Flagged(listOf(MailNews.Flags(id(121), read = true, starred = null, labels = null), MailNews.Flags(id(3), null, true, null))))
        val s = vm.state.await { it.rows[2].starred }
        assertFalse(s.rows[120].unread)
        assertEquals(0, asked.size)
        leave()
    }

    @Test
    fun `the page on screen shows what was read elsewhere while the list was away`() = runBlocking<Unit> {
        val (_, vm) = list()
        read += 121
        back(vm, 120..130)
        vm.state.await { !it.rows[120].unread }
        leave()
    }

    @Test
    fun `a list of conversations loses its ghosts too`() = runBlocking<Unit> {
        val (_, vm) = list(grouped = true)
        folder -= 120
        back(vm, 120..130)
        vm.state.await { s -> s.rows.none { it.id == id(120) } }
        quiet()
        // The page read again has its fifty mails: one more at the end.
        assertEquals(((1..151) - 120).toList(), vm.numbers())
        leave()
    }

    @Test
    fun `the copy on the phone does not bring the ghost back`() = runBlocking<Unit> {
        val (repo, vm) = list()
        val ghost = repo.row(id(120))!!
        cache.putMessage(ghost.id, ghost.accountId, "{}", ghost.toCached())
        folder -= 120
        back(vm, 120..130)
        vm.state.await { s -> s.rows.none { it.id == id(120) } }
        quiet()
        assertEquals(emptyList<String>(), cache.folderRows(listOf(ACCOUNT_A), "INBOX").map { it.id })
        repo.loadFirst(Mailbox.Unified, keepOlder = true)
        assertTrue(repo.pages.value.getValue(Mailbox.Unified).rows.none { it.id == id(120) })
        leave()
    }
}
