package io.selfhostr.plimail.feature.contacts

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModelStore
import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.ContactsApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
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
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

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

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val method = request.method!!
                calls += "$method $path"
                val id = path.substringAfterLast('/')
                if (method == "GET") {
                    if (!reads) return silence()
                    val q = request.requestUrl!!.queryParameter("q").orEmpty()
                    fun found(all: Map<String, JsonObject>) = JsonArray(all.values.filter { q.lowercase() in it.toString().lowercase() })
                    return when (path) {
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
                val answer = when {
                    method == "DELETE" -> json(200, """{"ok":true}""").also { local.remove(id); book.remove(id) }
                    path == "/api/contacts" -> "l${local.size}".let { new -> json(201, stored(new, body!!).also { local[new] = it }.toString()) }
                    path == "/api/address-books/b1/contacts" -> "r${book.size}".let { new -> json(201, card(new, body!!, 1).also { book[new] = it }.toString()) }
                    method == "PATCH" -> json(200, stored(id, body!!).also { local[id] = it }.toString())
                    body!!["etag"] != book[id]!!["etag"] -> json(409, """{"error":"changed","code":"conflict"}""")
                    else -> json(200, card(id, body, 2).also { book[id] = it }.toString())
                }
                return if (now == Way.ActsInSilence) silence() else answer
            }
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

    private val screens = ViewModelStore()

    private fun form(source: String = "local") = ContactEditViewModel(SavedStateHandle(mapOf("source" to source)), repository).also { vm ->
        screens.put("form", vm)
        vm.settleMs = 0
        vm.edit { it.copy(firstName = "Lina", lastName = "Morel", phones = listOf("+41 79 555 01 02"), note = "Rencontrée au salon") }
    }

    private fun ContactEditViewModel.save(way: Way): ContactEditUiState {
        this@LostAnswerTest.way = way
        save()
        return runBlocking { state.until { !it.saving } }
    }

    private fun count(call: String) = calls.count { it == call }

    @AfterEach
    fun close() = mock.close()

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
}
