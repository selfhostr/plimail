package io.selfhostr.plimail.feature.contacts.phone

import android.Manifest
import android.accounts.Account
import android.accounts.AccountManager
import android.app.Application
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.feature.contacts.Routes
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Clock

/** Plimail's contacts in the phone, among those of the person, which no test may see changed ([intact]). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PhoneContactsTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val type = context.packageName
    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val server = mock.server.url("/").toString()
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current)
    private val accounts = AccountManager.get(context)
    private val phone = Robolectric.buildContentProvider(FakeContactsProvider::class.java).create(ContactsContract.AUTHORITY).get()
    private lateinit var own: List<String>

    /** As after the end of the process. */
    private fun app() = PhoneContacts(context, sessions, mock.api(), mock.api(), Clock.systemUTC())

    private fun mine() = phone.lines(type)

    private fun names() = phone.values(CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE, "data1").map { it.single()!! }

    @Before
    fun start() {
        shadowOf(context).grantPermissions(Manifest.permission.WRITE_CONTACTS)
        sessions.signedIn(StoredSession(server, "plmd_t", "d", "marie"))
        phone.addOwn(null, null, "Kept in the phone")
        // The worst neighbours: the same account name, the same ids.
        phone.addOwn(Account("marie", "com.google"), "b1:c1", "Kept at Google")
        phone.addOwn(Account("autre", type + ".other"), "local:l1", "Kept elsewhere")
        own = phone.lines(type, not = true)
        saved(local("l1", "Paul Plimail"))
        routes.on("GET /api/address-books", 200, "[${book("b1")}]")
        cards("b1", card("c1", "Léa Martin"), card("c2", "Ann Roux"))
    }

    @After
    fun intact() {
        if (::own.isInitialized) assertEquals(own, phone.lines(type, not = true))
        mock.close()
    }

    private fun saved(vararg rows: String, total: Int = rows.size) = again("GET /api/contacts", """{"contacts":[${rows.joinToString()}],"total":$total}""")

    private fun local(id: String, name: String) = """{"id":"$id","uid":"u","display_name":"$name","first_name":null,"last_name":null,
        "primary_email":null,"emails":[],"phones":[{"value":"+41 21 000 00 00","type":"work"}],"organization":null,"notes":"Secret","is_auto":false,"send_count":0,"last_sent":null,
        "etag":null,"created_at":"2026-01-01T10:00:00.000Z","updated_at":"2026-01-01T10:00:00.000Z","has_contact_photo":false}"""

    private fun book(id: String) = """{"id":"$id","accountId":"a","accountName":"dav","name":"$id","description":null,"readOnly":false,"contactCount":1,"lastError":null}"""

    private fun card(id: String, name: String, version: Int = 1, number: String = "+41 79 123 45 67") = """{"id":"$id","bookId":"b1","uid":"x","etag":"v$version","formattedName":"$name",
        "name":{"family":"F","given":"G","additional":"","prefixes":"","suffixes":""},"emails":[{"value":"$id@exemple.ch","types":["home"],"pref":true}],
        "phones":[{"value":"$number","types":["cell"],"pref":false}],"organization":"Atelier","categories":[],"hasPhoto":false,"photo":null,
        "addresses":[{"street":"Rue du Lac 1","city":"Lausanne","region":"","postalCode":"1003","country":"Suisse","types":["home"]}],"birthday":"--02-03","note":"Secret"}"""

    /** The book, and each of its cards. */
    private fun cards(book: String, vararg cards: String, truncated: Boolean = false) {
        again("GET /api/address-books/$book/contacts", """{"contacts":[${cards.joinToString()}],"truncated":$truncated}""")
        cards.forEach { again("GET /api/address-books/contacts/${Regex("\"id\":\"(.*?)\"").find(it)!!.groupValues[1]}", it) }
    }

    private fun again(route: String, body: String, status: Int = 200) {
        routes.reset(route)
        routes.on(route, status, body)
    }

    private fun on(): PhoneContacts = app().also { app ->
        runBlocking {
            assertTrue(app.turnOn())
            assertTrue(app.pass())
        }
    }

    /** A pass whose process ends at the moment [at] sets: what it remembers is what was on the disk then, whatever runs after. */
    private suspend fun killed(app: PhoneContacts, at: (() -> Unit) -> Unit) {
        val file = java.io.File(context.noBackupFilesDir, "phone-contacts.json")
        var disk = ByteArray(0)
        at {
            disk = file.readBytes()
            throw NoClassDefFoundError("killed")
        }
        assertTrue(runCatching { app.pass() }.exceptionOrNull() is NoClassDefFoundError)
        at {}
        file.writeBytes(disk)
    }

    @Test
    fun `off by default, and every field is written, read-only and under Plimail's account`() = runBlocking {
        val app = app()
        assertTrue(app.pass())
        assertFalse(app.choice.value.on)
        assertEquals(0, phone.writes)

        assertTrue(app.turnOn())
        assertTrue(app.pass())
        assertTrue(app.choice.value.on)
        assertEquals(listOf(Account("marie", type)), accounts.getAccountsByType(type).toList())
        assertEquals(1, phone.visible())
        assertEquals(3, mine().size)
        assertTrue(phone.readOnly())
        assertEquals(listOf("Léa Martin", "Ann Roux", "Paul Plimail"), names())
        assertEquals(listOf("+41 21 000 00 00", "${CommonDataKinds.Phone.TYPE_WORK}"), phone.values(CommonDataKinds.Phone.CONTENT_ITEM_TYPE, "data1", "data2")[2])
        assertEquals(listOf("+41 79 123 45 67", "${CommonDataKinds.Phone.TYPE_MOBILE}"), phone.values(CommonDataKinds.Phone.CONTENT_ITEM_TYPE, "data1", "data2")[0])
        assertEquals(listOf("c1@exemple.ch", "${CommonDataKinds.Email.TYPE_HOME}"), phone.values(CommonDataKinds.Email.CONTENT_ITEM_TYPE, "data1", "data2")[0])
        assertEquals(listOf("Atelier"), phone.values(CommonDataKinds.Organization.CONTENT_ITEM_TYPE, "data1")[0])
        assertEquals(listOf("Rue du Lac 1", "Lausanne", "1003", "Suisse"), phone.values(CommonDataKinds.StructuredPostal.CONTENT_ITEM_TYPE, "data4", "data7", "data9", "data10")[0])
        assertEquals(listOf("--02-03", "${CommonDataKinds.Event.TYPE_BIRTHDAY}"), phone.values(CommonDataKinds.Event.CONTENT_ITEM_TYPE, "data1", "data2")[0])
        // The notes stay in Plimail; the contacts collected from the mail sent are not asked for.
        assertFalse(mine().any { "Secret" in it })
        assertEquals("false", routes.calls("GET /api/contacts").last().requestUrl!!.queryParameter("is_auto"))
    }

    @Test
    fun `only the differences are read and written`() = runBlocking {
        on()
        phone.star("Léa Martin")
        val before = mine()
        // One write: the check that the rows are still there.
        phone.writes = 0
        val reads = routes.requests.count { "/address-books/contacts/" in it.path!! }
        assertTrue(app().pass())
        assertEquals(1, phone.writes)
        assertEquals(before, mine())
        assertEquals(reads, routes.requests.count { "/address-books/contacts/" in it.path!! })

        saved(local("l1", "Paul Plimail"), local("l2", "New Local"))
        cards("b1", card("c1", "Léa Nouveau", version = 2))
        assertTrue(app().pass())
        assertEquals(listOf("Paul Plimail", "New Local", "Léa Nouveau").sorted(), names().sorted())
        assertEquals(reads + 1, routes.requests.count { "/address-books/contacts/" in it.path!! })
        // The same row of the phone: still a favourite.
        assertEquals(before[0].take(6), mine()[0].take(6))
        assertTrue(mine()[0], "Léa Nouveau" in mine()[0] && ",1,1," in mine()[0])
    }

    @Test
    fun `a run killed in the middle of a write heals, without a contact twice or forgotten`() = runBlocking {
        val app = app()
        assertTrue(app.turnOn())
        killed(app) { phone.committed = it }
        assertEquals("in the phone, unknown to the app", 2, mine().size)

        // Deleted on the server before the next run: it must still be found.
        saved()
        cards("b1", card("c2", "Ann Roux"))
        assertTrue(app().pass())
        assertEquals(listOf("Ann Roux"), names())

        saved(local("l1", "Paul Plimail"))
        killed(app()) { phone.before = it }
        killed(app()) { phone.committed = it }
        assertTrue(app().pass())
        assertEquals(listOf("Ann Roux", "Paul Plimail"), names())
        assertEquals(2, mine().size)
    }

    @Test
    fun `turned off, signed out, another person, the account removed, all go`() = runBlocking {
        on().turnOff()
        assertEquals(emptyList<String>(), mine())
        assertEquals(0, accounts.getAccountsByType(type).size)
        assertTrue(app().pass())
        assertEquals(emptyList<String>(), mine())

        // A sign-out the app did not live to see: found at the next start.
        on()
        sessions.signOut()
        assertFalse(app().check())
        assertEquals(emptyList<String>(), mine())

        sessions.signedIn(StoredSession(server, "plmd_t", "d", "marie"))
        on()
        sessions.signedIn(StoredSession(server, "plmd_t", "d", "jean"))
        assertFalse(app().check())
        assertEquals(emptyList<String>(), mine())
        assertEquals(0, accounts.getAccountsByType(type).size)

        // Removed in Android's settings: that is turning it off, not something to put back.
        val app = on()
        accounts.removeAccountExplicitly(accounts.getAccountsByType(type).single())
        assertTrue(app.pass())
        assertFalse(app.choice.value.on)
        assertEquals(0, accounts.getAccountsByType(type).size)
    }

    @Test
    fun `without the permission any more the account goes, and Android erases its contacts`() = runBlocking {
        on()
        shadowOf(context).denyPermissions(Manifest.permission.WRITE_CONTACTS)
        val app = app()
        assertFalse(app.check())
        assertFalse(app.choice.value.on)
        assertEquals(0, accounts.getAccountsByType(type).size)
        assertFalse("the permission first", app.turnOn())
        phone.accountsAre(listOf(Account("marie", "com.google"), Account("autre", type + ".other")))
        assertEquals(emptyList<String>(), mine())
    }

    @Test
    fun `an erase cut short ends at the next start`() = runBlocking {
        on()
        // The file is the first thing an erase deletes.
        context.noBackupFilesDir.listFiles()!!.forEach { it.delete() }
        assertFalse(app().check())
        assertEquals(emptyList<String>(), mine())
        assertEquals(0, accounts.getAccountsByType(type).size)
    }

    @Test
    fun `a sign-out during a pass, nothing is written after it`() = runBlocking {
        val app = app()
        assertTrue(app.turnOn())
        phone.committed = {
            phone.committed = {}
            sessions.signOut()
        }
        assertTrue(app.pass())
        assertEquals(1, phone.batches.size)
        assertEquals(emptyList<String>(), mine())
    }

    @Test
    fun `an address book left out goes at once, comes back when asked, and goes with its account`() = runBlocking {
        val app = on()
        app.hide("b1", true)
        assertEquals(listOf("Paul Plimail"), names())
        assertTrue(app().pass())
        assertEquals(listOf("Paul Plimail"), names())
        app().let {
            it.hide("b1", false)
            assertTrue(it.pass())
        }
        assertEquals(3, mine().size)
        again("GET /api/address-books", "[]")
        assertTrue(app().pass())
        assertEquals(listOf("Paul Plimail"), names())
    }

    @Test
    fun `someone added in Plimail who is in an address book too shows once, and again alone`() = runBlocking {
        on()
        saved(local("l1", "Léa Martin").replace("+41 21 000 00 00", "+41791234567"))
        assertTrue(app().pass())
        assertEquals(listOf("Léa Martin", "Ann Roux").sorted(), names().sorted())
        cards("b1", card("c2", "Ann Roux"))
        assertTrue(app().pass())
        assertEquals(listOf("Ann Roux", "Léa Martin"), names().sorted())
    }

    @Test
    fun `an answer that is missing, partial or not ours removes nothing`() = runBlocking {
        on()
        val before = mine()
        again("GET /api/address-books", "<html>Wi-Fi</html>")
        assertFalse(app().pass())
        again("GET /api/address-books", "[${book("b1")}]")
        again("GET /api/address-books/b1/contacts", """{"error":"busy"}""", status = 503)
        assertFalse(app().pass())
        cards("b1", card("c1", "Léa Martin"), truncated = true)
        assertTrue(app().pass())
        // Two of them say the server's own contacts, one is in the answer.
        routes.reset("GET /api/contacts")
        routes.on("GET /api/contacts", 200, """{"contacts":[],"total":2}""")
        assertTrue(app().pass())
        assertEquals(before, mine())
    }

    @Test
    fun `the phone's contacts erased as a whole are written again, over nobody`() = runBlocking {
        on()
        phone.eraseAll()
        // Theirs now have the numbers ours had.
        repeat(8) { phone.addOwn(Account("marie", "com.google"), "g$it", "Theirs $it") }
        own = phone.lines(type, not = true)
        cards("b1", card("c1", "Léa Nouveau", version = 2), card("c2", "Ann Roux"))
        assertTrue(app().pass())
        assertEquals(listOf("Ann Roux", "Léa Nouveau", "Paul Plimail"), names().sorted())
    }

    @Test
    fun `a row that is no longer ours is not written over`() = runBlocking {
        on()
        // Only this one is gone (another app deleted it), and changed on the server.
        val lea = mine()[0].substringBefore(',')
        phone.delete(
            ContactsContract.RawContacts.CONTENT_URI.buildUpon().appendQueryParameter(ContactsContract.CALLER_IS_SYNCADAPTER, "true").build(),
            "_id=?", arrayOf(lea),
        )
        cards("b1", card("c1", "Léa Nouveau", version = 2), card("c2", "Ann Nouveau", version = 2))
        assertTrue(app().pass())
        assertEquals(listOf("Ann Nouveau", "Léa Nouveau", "Paul Plimail"), names().sorted())
        assertEquals(3, mine().size)
    }

    @Test
    fun `many contacts go in batches, and one the phone refuses holds back no other`() = runBlocking {
        val many = (1..250).map { card("m$it", "Name $it", number = if (it == 7) "refuse-me" else "+4179$it") }
        cards("b1", *many.toTypedArray())
        phone.refused = "refuse-me"
        on()
        assertEquals(250, mine().size)
        assertFalse(names().contains("Name 7"))
        assertTrue(phone.batches.max() <= 400)
        phone.refused = null
        assertTrue(app().pass())
        assertEquals(251, mine().size)
    }
}
