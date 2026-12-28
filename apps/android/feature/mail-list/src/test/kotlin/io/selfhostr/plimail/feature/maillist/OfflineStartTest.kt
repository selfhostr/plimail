package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.core.database.RoomMailCache
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The app killed, then started again without network: the real cache (Room, in a file) is all there is. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OfflineStartTest {
    private val context = RuntimeEnvironment.getApplication()
    private val mock = MockServer(token = "plmd_test")
    private val routes = Routes(mock)
    private val network = TestNetwork()
    private val opened = mutableListOf<RoomMailCache>()

    private val first = row("11111111-0000-4000-8000-000000000001", "2026-12-03T09:42:00.000Z", count = 3, unread = 2)
    private val second = row("22222222-0000-4000-8000-000000000002", "2026-12-02T08:00:00.000Z", from = "GitHub", read = true)

    /** A start of the app: the last one's file closed, a new repository with nothing in memory. */
    private fun start(): MailRepository {
        closeCache()
        val cache = RoomMailCache.open(context, NAME).also { opened += it }
        return MailRepository(mock.api(), mock.api(), mock.api(), cache, network, mock.grouping())
    }

    private fun closeCache() {
        opened.forEach { it.close() }
        opened.clear()
    }

    @After
    fun close() {
        closeCache()
        context.deleteDatabase(NAME)
        mock.close()
    }

    @Test
    fun `the last list, accounts and folders read are there at the next start without network`() = runBlocking {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on("GET /api/accounts/$ACCOUNT_A/folders", 200, "[${folder(ACCOUNT_A, "INBOX", "INBOX", unread = 2)}]")
        routes.on("GET /api/mail/messages", 200, list(first, second, next = "c1"))
        start().run {
            refreshAccounts()
            refreshFolders(ACCOUNT_A)
            loadFirst(Mailbox.Unified)
        }
        offline()

        val repo = start()
        assertTrue(runCatching { repo.loadFirst(Mailbox.Unified) }.isFailure)
        val page = repo.pages.value[Mailbox.Unified]!!
        assertEquals(listOf(first, second).map { idOf(it) }, page.rows.map { it.id })
        assertEquals("Camille Rochat", page.rows[0].fromName)
        assertEquals(2, page.rows[0].unreadCount)
        assertTrue(page.endReached)

        assertTrue(runCatching { repo.refreshAccounts() }.isFailure)
        assertEquals(listOf(ACCOUNT_A), repo.accounts.value!!.map { it.id })
        assertEquals(listOf("INBOX"), repo.folders.value[ACCOUNT_A]!!.map { it.path })
    }

    @Test
    fun `sign-out leaves nothing for the next start`() = runBlocking {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on("GET /api/mail/messages", 200, list(first))
        start().run {
            refreshAccounts()
            loadFirst(Mailbox.Unified)
            clear()
        }
        offline()

        val repo = start()
        assertTrue(runCatching { repo.loadFirst(Mailbox.Unified) }.isFailure)
        assertNull(repo.pages.value[Mailbox.Unified])
        assertTrue(runCatching { repo.refreshAccounts() }.isFailure)
        assertNull(repo.accounts.value)
    }

    @Test
    fun `an account removed on the server takes its mail off the phone`() = runBlocking {
        val other = row("33333333-0000-4000-8000-000000000003", "2026-12-01T08:00:00.000Z", account = ACCOUNT_B)
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")},${account(ACCOUNT_B, "Pro", "pro@exemple.ch", "#ff7d7d")}]")
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on("GET /api/mail/messages", 200, list(first, other))
        start().run {
            refreshAccounts()
            loadFirst(Mailbox.Unified)
            refreshAccounts()
        }
        offline()

        val repo = start()
        runCatching { repo.loadFirst(Mailbox.Unified) }
        assertEquals(listOf(idOf(first)), repo.pages.value[Mailbox.Unified]!!.rows.map { it.id })
    }

    /** Every request now drops its connection without an answer, as with no network. */
    private fun offline() {
        mock.server.dispatcher = object : okhttp3.mockwebserver.Dispatcher() {
            override fun dispatch(request: okhttp3.mockwebserver.RecordedRequest) =
                MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
        }
    }

    private fun idOf(row: String) = row.substringAfter("\"id\":\"").substringBefore('"')

    private companion object {
        const val NAME = "mail-cache-offline-start.db"
    }
}
