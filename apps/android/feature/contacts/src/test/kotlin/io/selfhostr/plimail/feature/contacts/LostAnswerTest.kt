package io.selfhostr.plimail.feature.contacts

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModelStore
import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.ContactsApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.DiskMoveFiles
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveFiles
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.NetworkModule
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.network.UnfinishedMoves
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.time.Clock
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/** A contacts server that keeps what it is sent, and may act without answering, or lose the request. */
class LostAnswerTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private enum class Way { Answers, ActsInSilence, Loses, Refuses }

    private val mock = MockServer(token = "plmd_t")
    private val repository = ContactsRepository(mock.api<ContactsApi>(), mock.api<AddressBooksApi>())
    private val local = ConcurrentHashMap<String, JsonObject>()
    private val book = ConcurrentHashMap<String, JsonObject>()
    private val calls = CopyOnWriteArrayList<String>()

    @Volatile
    private var way = Way.Answers

    @Volatile
    private var reads = true

    /** A server that takes the key of a creation; an older one ignores it. */
    @Volatile
    private var takesKeys = false

    /** What happens on the server just before the next request of this kind. */
    @Volatile
    private var meanwhile: Pair<(String) -> Boolean, () -> Unit>? = null

    /** So many creations have no answer, whatever the [way]. */
    private val silent = AtomicInteger()
    private val keys = CopyOnWriteArrayList<String?>()

    /** The path a key was used on, the id it made, and what was sent. */
    private val byKey = ConcurrentHashMap<String, Triple<String, String, JsonObject>>()

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val method = request.method!!
                calls += "$method $path"
                val id = path.substringAfterLast('/')
                meanwhile?.takeIf { it.first("$method $path") }?.let {
                    meanwhile = null
                    it.second()
                }
                if (method == "GET") {
                    if (!reads) return silence()
                    val q = request.requestUrl!!.queryParameter("q").orEmpty()
                    fun found(all: Map<String, JsonObject>) = JsonArray(all.values.filter { q.lowercase() in it.toString().lowercase() })
                    return when (path) {
                        "/api/auth/me" -> json(200, me())
                        "/api/address-books" -> json(200, "[]")
                        "/api/contacts" -> found(local).let { json(200, """{"contacts":$it,"total":${it.size}}""") }
                        "/api/address-books/b1/contacts" -> json(200, """{"contacts":${found(book)},"truncated":false}""")
                        else -> (local[id] ?: book[id])?.let { json(200, it.toString()) } ?: json(404, """{"error":"Not found"}""")
                    }
                }
                val now = way
                if (now == Way.Refuses) return json(400, """{"error":"Invalid body"}""")
                if (now == Way.Loses) return silence()
                val body = request.body.readUtf8().takeIf { it.isNotEmpty() }?.let { Json.parseToJsonElement(it).jsonObject }
                val key = request.getHeader("X-Idempotency-Key")
                val creates = method == "POST"
                if (creates) keys += key
                val answer = when {
                    creates && takesKeys && key != null && byKey.containsKey(key) -> again(byKey.getValue(key), path, body!!)
                    !creates && local[id] == null && book[id] == null -> json(404, """{"error":"Not found"}""")
                    method == "DELETE" -> json(200, """{"ok":true}""").also { local.remove(id); book.remove(id) }
                    path == "/api/contacts" -> "l${local.size}".let { new -> json(201, stored(new, body!!).also { local[new] = it }.toString()) }
                    path == "/api/address-books/b1/contacts" -> "r${book.size}".let { new -> json(201, card(new, body!!, 1).also { book[new] = it }.toString()) }
                    method == "PATCH" -> json(200, stored(id, body!!).also { local[id] = it }.toString())
                    body!!["etag"] != book[id]!!["etag"] -> json(409, """{"error":"changed","code":"conflict"}""")
                    else -> json(200, card(id, body, 2).also { book[id] = it }.toString())
                }
                if (creates && takesKeys && key != null) {
                    byKey.putIfAbsent(key, Triple(path, if (path == "/api/contacts") "l${local.size - 1}" else "r${book.size - 1}", body!!))
                }
                val silent = creates && silent.getAndUpdate { maxOf(0, it - 1) } > 0
                return if (silent || now == Way.ActsInSilence) silence() else answer
            }
        }
    }

    private fun me() = """{"user":{"id":"u1","username":"alice","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,
        "hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false${if (takesKeys) ""","createKeys":true""" else ""}}}"""

    /** specs/api/calendar.md#create-keys. */
    private fun again(first: Triple<String, String, JsonObject>, path: String, body: JsonObject): MockResponse {
        val (of, id, content) = first
        val there = local[id] ?: book[id]
        return when {
            of != path -> json(409, """{"error":"x","code":"create_changed"}""")
            there == null -> json(409, """{"error":"x","code":"create_gone"}""")
            content != body -> json(409, """{"error":"x","code":"create_changed","id":"$id"}""")
            else -> json(201, there.toString())
        }
    }

    private fun silence() = MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)

    private fun json(status: Int, body: String) = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

    /** An empty text is stored as none. */
    private fun JsonObject.kept(key: String): JsonElement = this[key]?.takeIf { it is JsonPrimitive && it !is JsonNull && it.content.isNotEmpty() } ?: JsonNull

    private fun stored(id: String, body: JsonObject) = buildJsonObject {
        put("id", id)
        put("uid", "u-$id")
        put("display_name", body.kept("displayName"))
        put("first_name", body.kept("firstName"))
        put("last_name", body.kept("lastName"))
        put("primary_email", body["emails"]!!.jsonArray.firstOrNull()?.jsonObject?.get("value") ?: JsonNull)
        put("emails", body["emails"]!!)
        put("phones", body["phones"]!!)
        put("organization", body.kept("organization"))
        put("notes", body.kept("notes"))
        put("is_auto", false)
        put("send_count", 0)
        put("created_at", "2026-01-01T10:00:00.000Z")
        put("updated_at", "2026-01-01T10:00:00.000Z")
        put("has_contact_photo", false)
    }

    private fun card(id: String, body: JsonObject, version: Int) = buildJsonObject {
        fun values(key: String) = JsonArray(body[key]!!.jsonArray.map { buildJsonObject { put("value", it.jsonObject["value"]!!); put("types", JsonArray(emptyList())); put("pref", false) } })
        val name = body["name"]!!.jsonObject
        put("id", id)
        put("bookId", "b1")
        put("etag", "v$version")
        put("formattedName", body["formattedName"] ?: JsonPrimitive(""))
        put("name", buildJsonObject {
            put("family", name["family"]!!)
            put("given", name["given"]!!)
            listOf("additional", "prefixes", "suffixes").forEach { put(it, "") }
        })
        put("emails", values("emails"))
        put("phones", values("phones"))
        put("organization", body.kept("organization"))
        put("categories", JsonArray(emptyList()))
        put("hasPhoto", false)
        put("addresses", JsonArray(emptyList()))
        put("note", body.kept("note"))
    }

    @TempDir
    lateinit var dir: File
    private var full = false
    private val kept by lazy {
        val disk = DiskMoveFiles(dir)
        KeptMoves(object : MoveFiles by disk {
            override fun write(owner: String, id: String, text: String) = !full && disk.write(owner, id, text)
        })
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current)
        .apply { signedIn(StoredSession(mock.server.url("/").toString(), "plmd_t", "d", "alice")) }

    /** As the application does, once it is in front. */
    private val resumer by lazy {
        val lock = AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = kept)
        MoveResumer(
            kept, sessions, lock, NetworkModule.createKeys(mock.api<AuthApi>()), CreateTimes(0, listOf(0, 0)), setOf(ContactMoves(repository, notices)), scope,
        ).also {
            it.follow(scope)
            it.onScreen(true)
        }
    }

    private val screens = ViewModelStore()
    private val moves by lazy { UnfinishedMoves() }
    private val notices = ContactNotices()

    private fun form(source: String = "local") = ContactEditViewModel(
        SavedStateHandle(mapOf("source" to source)), repository, NetworkModule.createKeys(mock.api<AuthApi>()), CreateTimes(0, listOf(0, 0)), moves, notices, kept, resumer,
    ).also { vm ->
        screens.put("form", vm)
        vm.edit { it.copy(firstName = "Lina", lastName = "Morel", phones = listOf("+41 79 555 01 02"), note = "Rencontrée au salon") }
    }

    private fun ContactEditViewModel.save(way: Way): ContactEditUiState {
        this@LostAnswerTest.way = way
        save()
        return runBlocking { state.until { !it.saving } }
    }

    private fun count(call: String) = calls.count { it == call }

    @AfterEach
    fun close() {
        scope.cancel()
        mock.close()
    }

    @Test
    fun `a contact that arrived without an answer is not sent again, and the list reads again`() {
        for ((source, call) in listOf("local" to "POST /api/contacts", "b1" to "POST /api/address-books/b1/contacts")) {
            val vm = form(source)
            assertEquals(ContactError.Network, vm.save(Way.ActsInSilence).error, source)
            val changes = repository.changes.value
            val s = vm.save(Way.Answers)
            assertEquals("Lina Morel", s.saved?.name, source)
            assertEquals(1, count(call), source)
            assertTrue(repository.changes.value > changes, source)
        }
    }

    @Test
    fun `a contact that did not arrive is sent`() {
        val vm = form()
        assertEquals(ContactError.Network, vm.save(Way.Loses).error)
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(2, count("POST /api/contacts"))
        assertEquals(1, local.size)
    }

    @Test
    fun `without a server to ask, nothing is sent and the form stays`() {
        val vm = form()
        vm.save(Way.ActsInSilence)
        reads = false
        val s = vm.save(Way.Answers)
        assertEquals(ContactError.Unchecked, s.error)
        assertEquals("Lina", s.draft.firstName)
        assertEquals(1, count("POST /api/contacts"))
    }

    @Test
    fun `an identical contact of before is not taken for the one that did not arrive`() {
        assertNotNull(form().save(Way.Answers).saved)
        val vm = form()
        vm.save(Way.Loses)
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(2, local.size)
    }

    @Test
    fun `a form changed after the contact arrived changes that contact`() {
        for ((source, all) in listOf("local" to local, "b1" to book)) {
            val vm = form(source)
            vm.save(Way.ActsInSilence)
            vm.edit { it.copy(lastName = "Morel-Roy") }
            // The change has no answer either: the card is read again, with its new version.
            assertEquals(ContactError.Network, vm.save(Way.ActsInSilence).error, source)
            vm.edit { it.copy(emails = listOf("lina@example.com")) }
            assertEquals("Lina Morel-Roy", vm.save(Way.Answers).saved?.name, source)
            assertEquals("lina@example.com", all.values.single()["emails"]!!.jsonArray.single().jsonObject["value"]!!.jsonPrimitive.content, source)
        }
    }

    @Test
    fun `a contact that arrived elsewhere than where it is wanted now is taken away first`() {
        val vm = form()
        vm.save(Way.ActsInSilence)
        vm.onTarget(ContactSource.Book("b1"))
        assertNotNull(vm.save(Way.Answers).saved)
        assertTrue(local.isEmpty())
        assertEquals(1, book.size)
    }

    @Test
    fun `a refusal is not looked into`() {
        val vm = form()
        assertEquals(ContactError.Save, vm.save(Way.Refuses).error)
        assertNotNull(vm.save(Way.Answers).saved)
        // What is there is read before each first sending, and never a contact alone.
        assertEquals(2, count("GET /api/contacts"))
        assertEquals(2, count("POST /api/contacts"))
    }

    @Test
    fun `a form left without an answer makes the list read again`() {
        val vm = form()
        vm.save(Way.ActsInSilence)
        val changes = repository.changes.value
        screens.clear()
        assertEquals(changes + 1, repository.changes.value)
    }

    // ---- On a server that takes a key --------------------------------------------------------------------

    private val both = listOf("local" to "/api/contacts", "b1" to "/api/address-books/b1/contacts")

    @Test
    fun `with a key, a lost answer is asked for again at once and nothing is looked for`() {
        takesKeys = true
        for ((source, path) in both) {
            keys.clear()
            silent.set(1)
            assertEquals("Lina Morel", form(source).save(Way.Answers).saved?.name, source)
            assertEquals(2, count("POST $path"), source)
            assertEquals(0, count("GET $path"), source)
            assertEquals(1, keys.toSet().size, source)
            assertNotNull(keys.first(), source)
        }
        assertEquals(1 to 1, local.size to book.size)
    }

    @Test
    fun `with a key, no answer at all is said, and a changed form changes the contact`() {
        takesKeys = true
        for ((source, all) in listOf("local" to local, "b1" to book)) {
            val vm = form(source)
            assertEquals(ContactError.NoAnswer, vm.save(Way.ActsInSilence).error, source)
            vm.edit { it.copy(lastName = "Morel-Roy") }
            assertEquals("Lina Morel-Roy", vm.save(Way.Answers).saved?.name, source)
            assertEquals(1, all.size, source)
        }
        assertEquals(1, count("GET /api/address-books/contacts/r0"))
    }

    @Test
    fun `with a key, a contact that arrived elsewhere is taken away first, both ways`() {
        takesKeys = true
        val vm = form()
        vm.save(Way.ActsInSilence)
        vm.onTarget(ContactSource.Book("b1"))
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(0 to 1, local.size to book.size)
        assertNotEquals(keys.first(), keys.last())
        book.clear()
        val other = form("b1")
        other.save(Way.ActsInSilence)
        other.onTarget(ContactSource.Local)
        assertNotNull(other.save(Way.Answers).saved)
        assertEquals(1 to 0, local.size to book.size)
    }

    @Test
    fun `with a key, a contact deleted since is said, then made anew`() {
        takesKeys = true
        val vm = form()
        vm.save(Way.ActsInSilence)
        local.clear()
        assertEquals(ContactError.Deleted, vm.save(Way.Answers).error)
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(1, local.size)
    }

    @Test
    fun `an older server gets no key`() {
        assertNotNull(form().save(Way.Answers).saved)
        assertNull(keys.single())
    }

    // ---- A contact that is no longer under the id it was made with -----------------------------------------

    /** A sync gives the only contact of [all] another id. */
    private fun renamed(all: ConcurrentHashMap<String, JsonObject>) {
        val old = all.keys.single()
        all["moved"] = JsonObject(all.remove(old)!! + ("id" to JsonPrimitive("moved")))
        byKey.replaceAll { _, made -> if (made.second == old) made.copy(second = "moved") else made }
    }

    private val reading = { call: String -> call.startsWith("GET ") && (call.endsWith("/l0") || call.endsWith("/r0")) }
    private val changing = { call: String -> call.startsWith("PATCH ") || call.startsWith("PUT ") }
    private val deleting = { call: String -> call.startsWith("DELETE ") }

    /** On the server for its first form, without the phone knowing; the form says something else now. */
    private fun arrivedThenChanged(source: String): ContactEditViewModel {
        takesKeys = true
        val vm = form(source)
        assertEquals(ContactError.NoAnswer, vm.save(Way.ActsInSilence).error, source)
        vm.edit { it.copy(lastName = "Morel-Roy") }
        keys.clear()
        return vm
    }

    @Test
    fun `a contact a sync gave another id is changed there, and not made twice`() {
        for ((source, all) in listOf("local" to local, "b1" to book)) {
            for (at in listOf(reading, changing)) {
                local.clear()
                book.clear()
                val vm = arrivedThenChanged(source)
                meanwhile = at to { renamed(all) }
                assertEquals("Lina Morel-Roy", vm.save(Way.Answers).saved?.name, source)
                assertNull(meanwhile)
                assertEquals(setOf("moved"), all.keys.toSet(), source)
                assertTrue("Morel-Roy" in all.getValue("moved").toString(), source)
                assertEquals(1, keys.toSet().size, source)
            }
        }
    }

    @Test
    fun `a contact deleted before its change is said, and only the next save makes another`() {
        val vm = arrivedThenChanged("local")
        meanwhile = reading to local::clear
        assertEquals(ContactError.Deleted, vm.save(Way.Answers).error)
        assertTrue(local.isEmpty())
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(1, local.size)
        assertNotEquals(keys.first(), keys.last())
    }

    @Test
    fun `a server that takes no key any more is not sent the contact again by itself`() {
        val vm = arrivedThenChanged("local")
        meanwhile = reading to {
            renamed(local)
            takesKeys = false
        }
        assertEquals(ContactError.CannotTell, vm.save(Way.Answers).error)
        assertEquals(1, keys.size)
        assertEquals(1, local.size)
    }

    @Test
    fun `where the contact is now, left without an answer, stays a doubt`() {
        val vm = arrivedThenChanged("local")
        meanwhile = reading to {
            renamed(local)
            silent.set(3)
        }
        assertEquals(ContactError.NoAnswer, vm.save(Way.Answers).error)
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(1, keys.toSet().size)
        assertEquals(1, local.size)
    }

    @Test
    fun `a contact with another id is not left behind where it is not wanted`() {
        for (at in listOf(reading, deleting)) {
            local.clear()
            book.clear()
            val vm = arrivedThenChanged("local")
            vm.onTarget(ContactSource.Book("b1"))
            meanwhile = at to { renamed(local) }
            assertNotNull(vm.save(Way.Answers).saved)
            assertNull(meanwhile)
            assertEquals(0 to 1, local.size to book.size)
        }
    }

    @Test
    fun `back where it was after a delete without an answer, the contact is created again`() {
        for (arrives in listOf(true, false)) {
            local.clear()
            book.clear()
            val vm = arrivedThenChanged("local")
            vm.onTarget(ContactSource.Book("b1"))
            meanwhile = deleting to { way = if (arrives) Way.ActsInSilence else Way.Loses }
            assertEquals(ContactError.Network, vm.save(Way.Answers).error)
            vm.onTarget(ContactSource.Local)
            assertEquals("Lina Morel-Roy", vm.save(Way.Answers).saved?.name, "$arrives")
            assertEquals(1 to 0, local.size to book.size)
        }
    }

    @Test
    fun `after a delete without an answer, the contact is created where it is wanted`() {
        val vm = arrivedThenChanged("local")
        vm.onTarget(ContactSource.Book("b1"))
        meanwhile = deleting to { way = Way.ActsInSilence }
        assertEquals(ContactError.Network, vm.save(Way.Answers).error)
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(0 to 1, local.size to book.size)
    }

    @Test
    fun `deleted and not created again is said, and the next save creates`() {
        for ((answer, removed) in listOf(Way.Refuses to Removed.NotMade, Way.ActsInSilence to Removed.Unsure)) {
            local.clear()
            book.clear()
            val vm = arrivedThenChanged("local")
            vm.onTarget(ContactSource.Book("b1"))
            // The delete is answered; what follows goes the other way.
            meanwhile = deleting to { meanwhile = { call: String -> call.startsWith("POST ") } to { way = answer } }
            assertEquals(removed, vm.save(Way.Answers).removed)
            assertTrue(local.isEmpty())
            assertNotNull(vm.save(Way.Answers).saved)
            assertEquals(0 to 1, local.size to book.size)
        }
    }

    // ---- The form left in between -------------------------------------------------------------------------

    private fun eventually(check: () -> Boolean) {
        val end = System.currentTimeMillis() + 5_000
        while (!check()) {
            check(System.currentTimeMillis() < end) { "never: $calls ${notices.all.value}" }
            Thread.sleep(10)
        }
    }

    /** The form is left while the server is at the delete of its contact; the creation in the book then goes [after]. */
    private fun leaveDuringDelete(before: () -> Unit = {}, after: () -> Unit) {
        val vm = arrivedThenChanged("local")
        vm.onTarget(ContactSource.Book("b1"))
        val there = CountDownLatch(1)
        val left = CountDownLatch(1)
        meanwhile = deleting to {
            there.countDown()
            left.await(5, TimeUnit.SECONDS)
            meanwhile = { call: String -> call.startsWith("POST ") } to after
        }
        way = Way.Answers
        vm.save()
        assertTrue(there.await(5, TimeUnit.SECONDS))
        screens.clear()
        before()
        left.countDown()
    }

    @Test
    fun `the form left between the delete and the creation, the contact is created`() {
        leaveDuringDelete { }
        eventually { book.size == 1 }
        assertTrue(local.isEmpty())
        assertTrue(notices.all.value.isEmpty())
    }

    @Test
    fun `left before a failure of the creation, the list says it until it is dismissed, and reads again`() {
        for ((answer, kind) in listOf(Way.Refuses to ContactNotice.Kind.Removed, Way.ActsInSilence to ContactNotice.Kind.UnderWay)) {
            local.clear()
            book.clear()
            val list = ContactsListViewModel(repository, notices, resumer)
            val reads = java.util.concurrent.atomic.AtomicInteger(Int.MAX_VALUE)
            leaveDuringDelete {
                way = answer
                reads.set(count("GET /api/contacts"))
            }
            eventually { list.notices.value.map { it.kind to it.name } == listOf(kind to "Lina Morel-Roy") }
            assertEquals(answer == Way.Refuses, list.notices.value.single().lost)
            eventually { count("GET /api/contacts") > reads.get() }
            if (answer == Way.Refuses) list.discard(list.notices.value.single()) else {
                way = Way.Answers
                runBlocking { resumer.resume().join() }
                assertEquals(1, book.size)
            }
            eventually { list.notices.value.isEmpty() && records() == 0 }
        }
    }

    @Test
    fun `an ordinary creation ends with the form`() {
        takesKeys = true
        val vm = form()
        val there = CountDownLatch(1)
        val left = CountDownLatch(1)
        meanwhile = { call: String -> call.startsWith("POST ") } to {
            there.countDown()
            left.await(5, TimeUnit.SECONDS)
            silent.set(1)
        }
        way = Way.Answers
        vm.save()
        assertTrue(there.await(5, TimeUnit.SECONDS))
        screens.clear()
        left.countDown()
        Thread.sleep(300)
        assertEquals(1, keys.size)
    }

    @Test
    fun `after a sign-out nothing more is sent, nor said`() {
        val leave = {
            sessions.signOut()
            moves.forget()
            resumer.forget()
            kept.leave()
        }
        leaveDuringDelete(before = leave) { }
        Thread.sleep(300)
        assertTrue(book.isEmpty())
        assertTrue(notices.all.value.isEmpty())
    }

    @Test
    fun `someone else's delete of the contact made anew is the only thing said`() {
        val vm = arrivedThenChanged("local")
        vm.onTarget(ContactSource.Book("b1"))
        meanwhile = deleting to { silent.set(3) }
        assertEquals(Removed.Unsure, vm.save(Way.Answers).removed)
        book.clear()
        val state = vm.save(Way.Answers)
        assertEquals(ContactError.Deleted to null, state.error to state.removed)
    }

    // ---- The app ends in between ---------------------------------------------------------------------------

    /** The next start of the app, with what is on the disk and nothing else. */
    private inner class Restarted {
        val kept = KeptMoves(DiskMoveFiles(dir))
        val notices = ContactNotices()
        val sessions = SessionRepository(InMemorySessionStore(), mock.current)
            .apply { signedIn(StoredSession(mock.server.url("/").toString(), "plmd_t", "d", "alice")) }
        val createKeys = NetworkModule.createKeys(mock.api<AuthApi>())
        val times = CreateTimes(0, listOf(0, 0))
        val resumer = MoveResumer(
            kept, sessions, AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = kept), createKeys, times,
            setOf(ContactMoves(repository, notices)), TestNetwork(),
        )

        fun resume() = runBlocking { resumer.resume().join() }

        fun reopened(): ContactEditViewModel = ContactEditViewModel(
            SavedStateHandle(mapOf("source" to "local", "move" to notices.all.value.single().move)), repository, createKeys, times, moves, notices, kept, resumer,
        ).also {
            screens.put("again", it)
            eventually { !it.state.value.loading }
        }
    }

    private fun records() = dir.walk().filter { it.isFile }.count()

    /**
     * The app ends while the server is at the delete of a contact on its way to the book, which [arrives] or not: its
     * process never hears of it.
     */
    private fun killedAtDelete(arrives: Boolean) {
        val vm = arrivedThenChanged("local")
        vm.onTarget(ContactSource.Book("b1"))
        val there = CountDownLatch(1)
        meanwhile = deleting to {
            there.countDown()
            // As if the process was gone: whatever it goes on with meets a phone without its server.
            way = if (arrives) Way.ActsInSilence else Way.Loses
        }
        way = Way.Answers
        vm.save()
        assertTrue(there.await(5, TimeUnit.SECONDS))
        eventually { !vm.state.value.saving }
        way = Way.Answers
        keys.clear()
        calls.clear()
    }

    @Test
    fun `killed at the delete, the contact is made once at the next start`() {
        killedAtDelete(arrives = true)
        assertEquals(0 to 0, local.size to book.size)
        val app = Restarted()
        app.resume()
        assertEquals(1, book.size)
        assertTrue("Morel-Roy" in book.values.single().toString())
        assertEquals(0, records())
        assertTrue(app.notices.all.value.isEmpty())
        Restarted().resume()
        assertEquals(1, book.size)
    }

    @Test
    fun `killed before the delete, the contact stays, and the form opens again`() {
        killedAtDelete(arrives = false)
        val app = Restarted()
        app.resume()
        assertEquals(1 to 0, local.size to book.size)
        assertTrue(calls.none { it.startsWith("DELETE") || it.startsWith("POST") })
        assertEquals(listOf(ContactNotice.Kind.Untouched to "Lina Morel-Roy"), app.notices.all.value.map { it.kind to it.name })
        val vm = app.reopened()
        assertEquals("Morel-Roy", vm.state.value.draft.lastName)
        assertEquals(ContactSource.Book("b1"), vm.state.value.target)
        assertTrue(app.notices.all.value.isEmpty())
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(0 to 1, local.size to book.size)
        assertEquals(0, records())
    }

    @Test
    fun `a contact refused at the next start opens again, and goes with its key`() {
        killedAtDelete(arrives = true)
        val app = Restarted()
        meanwhile = { call: String -> call == "POST /api/address-books/b1/contacts" } to { way = Way.Refuses }
        app.resume()
        assertTrue(app.notices.all.value.single().lost)
        val vm = app.reopened()
        assertEquals(Removed.NotMade, vm.state.value.removed)
        vm.edit { it.copy(note = "") }
        assertNotNull(vm.save(Way.Answers).saved)
        assertEquals(1, book.size)
        assertEquals(0, records())
        // Opened again once it is over: the form closes by itself.
        val late = ContactEditViewModel(
            SavedStateHandle(mapOf("source" to "local", "move" to "gone")), repository, app.createKeys, app.times, moves, app.notices, app.kept, app.resumer,
        )
        eventually { late.state.value.over }
    }

    @Test
    fun `closed again, the contact is said again over the list, and kept`() {
        killedAtDelete(arrives = true)
        val app = Restarted()
        meanwhile = { call: String -> call == "POST /api/address-books/b1/contacts" } to { way = Way.Refuses }
        app.resume()
        app.reopened()
        assertTrue(app.notices.all.value.isEmpty())
        screens.clear()
        app.resume()
        assertTrue(app.notices.all.value.single().lost)
        assertEquals(1, records())
        assertFalse(app.kept.isHeld(app.notices.all.value.single().move!!))
    }

    @Test
    fun `what cannot be written on the phone deletes nothing`() {
        val vm = arrivedThenChanged("local")
        vm.onTarget(ContactSource.Book("b1"))
        full = true
        assertEquals(ContactError.Save, vm.save(Way.Answers).error)
        assertTrue(calls.none { it.startsWith("DELETE") })
        assertEquals(1 to 0, local.size to book.size)
    }
}
