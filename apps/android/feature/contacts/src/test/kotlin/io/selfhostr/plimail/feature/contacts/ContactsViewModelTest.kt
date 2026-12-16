package io.selfhostr.plimail.feature.contacts

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.ContactsApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private fun local(id: String, name: String?, email: String, auto: Boolean = false) = """
    {"id":"$id","uid":"u-$id","display_name":${name?.let { "\"$it\"" } ?: "null"},"first_name":null,"last_name":null,
     "primary_email":"$email","emails":[{"value":"$email","type":"work","primary":true}],"phones":[],
     "organization":null,"notes":null,"is_auto":$auto,"send_count":0,"last_sent":null,"etag":"e",
     "created_at":"2026-01-01T10:00:00.000Z","updated_at":"2026-01-01T10:00:00.000Z","has_contact_photo":false}
""".trimIndent()

private const val BOOKS = """[{"id":"b1","accountId":"a1","accountName":"dav.exemple.ch","name":"Famille","description":null,"readOnly":false,"contactCount":1,"lastError":null}]"""

private const val REMOTE = """{"id":"c9","bookId":"b1","uid":"x","etag":"\"v1\"","formattedName":"Léa Martin",
  "name":{"family":"Martin","given":"Léa","additional":"","prefixes":"","suffixes":""},
  "emails":[{"value":"lea@exemple.ch","types":["home"],"pref":true}],"phones":[{"value":"+41 79 123 45 67","types":["cell"],"pref":false}],
  "organization":null,"categories":[],"hasPhoto":false,"photo":null,
  "addresses":[{"street":"Rue du Lac 1","city":"Lausanne","region":"","postalCode":"1003","country":"Suisse","types":["home"]}],
  "birthday":"--02-03","note":"Voisine"}"""

class ContactsViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ContactsRepository(mock.api<ContactsApi>(), mock.api<AddressBooksApi>())

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `the list groups by letter, accents folded, and the chips pick the source`() = runTest {
        routes.on("GET /api/address-books", 200, BOOKS)
        routes.on(
            "GET /api/contacts",
            200,
            """{"contacts":[${local("1", "Émile Roux", "emile@exemple.ch")},${local("2", "Claire Dubois", "claire@exemple.ch")},
            ${local("3", null, "42@exemple.ch", auto = true)},${local("4", "camille", "camille@exemple.ch")}],"total":4}""",
        )
        val vm = ContactsListViewModel(repository)
        val s = vm.state.until { !it.loading && it.books.isNotEmpty() }
        assertEquals(listOf("C", "E", "#"), s.groups.map { it.first })
        assertEquals(listOf("camille", "Claire Dubois"), s.groups[0].second.map { it.name })
        assertEquals(4, s.total)
        assertTrue(s.groups[2].second.single().collected)

        routes.reset("GET /api/contacts")
        routes.on("GET /api/contacts", 200, """{"contacts":[${local("3", null, "42@exemple.ch", auto = true)}],"total":1}""")
        vm.onFilter(ContactFilter.Collected)
        vm.state.until { !it.loading && it.total == 1 }
        assertEquals("true", routes.calls("GET /api/contacts").last().requestUrl!!.queryParameter("is_auto"))

        routes.on("GET /api/address-books/b1/contacts", 200, """{"contacts":[$REMOTE],"truncated":false}""")
        vm.onFilter(ContactFilter.InBook(s.books.single()))
        val book = vm.state.until { !it.loading && it.filter is ContactFilter.InBook }
        assertEquals(ContactSource.Book("b1"), book.groups.single().second.single().source)
        assertEquals("lea@exemple.ch", book.groups.single().second.single().email)
    }

    @Test
    fun `typing searches once, after a pause`() = runTest {
        routes.on("GET /api/address-books", 200, "[]")
        routes.on("GET /api/contacts", 200, """{"contacts":[],"total":0}""")
        val vm = ContactsListViewModel(repository)
        vm.state.until { !it.loading }
        val before = routes.calls("GET /api/contacts").size
        vm.onQuery("a")
        vm.onQuery("an")
        vm.onQuery("ann ")
        val s = vm.state.until { !it.loading && routes.calls("GET /api/contacts").size > before }
        val searches = routes.calls("GET /api/contacts").drop(before)
        assertEquals(listOf("ann"), searches.map { it.requestUrl!!.queryParameter("q") })
        assertTrue(s.empty)
    }

    @Test
    fun `a pull reloads the list and ends the refresh`() = runTest {
        routes.on("GET /api/address-books", 200, "[]")
        routes.on("GET /api/contacts", 200, """{"contacts":[],"total":0}""")
        val vm = ContactsListViewModel(repository)
        vm.state.until { !it.loading }
        routes.reset("GET /api/contacts")
        routes.on("GET /api/contacts", 200, """{"contacts":[${local("1", "Ann", "ann@exemple.ch")}],"total":1}""")
        vm.refresh()
        assertTrue(vm.state.value.refreshing)
        val s = vm.state.until { !it.refreshing && it.total == 1 }
        assertFalse(s.loading)
        assertEquals("Ann", s.groups.single().second.single().name)
    }

    @Test
    fun `a new contact needs a name or an address, then is created with its primary address`() = runTest {
        val vm = ContactEditViewModel(SavedStateHandle(mapOf("source" to "local")), repository)
        vm.save()
        assertEquals(ContactError.Required, vm.state.value.error)
        assertTrue(routes.calls("POST /api/contacts").isEmpty())

        routes.on("POST /api/contacts", 409, """{"error":"A contact with that email already exists"}""")
        vm.edit { it.copy(firstName = " Ann ", lastName = "Lee", emails = listOf(" ann@exemple.ch ", "")) }
        vm.save()
        assertEquals(ContactError.Duplicate, vm.state.until { !it.saving }.error)

        routes.reset("POST /api/contacts")
        routes.on("POST /api/contacts", 201, local("9", "Ann Lee", "ann@exemple.ch"))
        vm.save()
        val done = vm.state.until { it.saved != null }
        assertEquals("Ann Lee", done.saved!!.name)
        val body = Json.parseToJsonElement(routes.calls("POST /api/contacts").last().body.readUtf8()).jsonObject
        assertEquals("Ann Lee", body["displayName"]!!.jsonPrimitive.content)
        assertEquals("Ann", body["firstName"]!!.jsonPrimitive.content)
        val email = body["emails"]!!.jsonArray.single().jsonObject
        assertEquals("ann@exemple.ch", email["value"]!!.jsonPrimitive.content)
        assertTrue(email["primary"]!!.jsonPrimitive.boolean)
        assertEquals(0, body["phones"]!!.jsonArray.size)
    }

    @Test
    fun `editing a CardDAV card sends its etag and keeps the types, and a conflict says to sync`() = runTest {
        routes.on("GET /api/address-books/contacts/c9", 200, REMOTE)
        val vm = ContactEditViewModel(SavedStateHandle(mapOf("source" to "b1", "id" to "c9")), repository)
        val loaded = vm.state.until { !it.loading }
        assertEquals("Léa", loaded.draft.firstName)
        assertEquals(listOf("+41 79 123 45 67"), loaded.draft.phones)

        routes.on("PUT /api/address-books/contacts/c9", 409, """{"error":"This contact changed on the server","code":"conflict"}""")
        vm.edit { it.copy(phones = listOf("+41 79 000 00 00")) }
        vm.save()
        assertEquals(ContactError.Conflict, vm.state.until { !it.saving }.error)
        val body = Json.parseToJsonElement(routes.calls("PUT /api/address-books/contacts/c9").last().body.readUtf8()).jsonObject
        assertEquals("\"v1\"", body["etag"]!!.jsonPrimitive.content)
        val phone = body["phones"]!!.jsonArray.single().jsonObject
        assertEquals("+41 79 000 00 00", phone["value"]!!.jsonPrimitive.content)
        assertEquals("cell", phone["types"]!!.jsonArray.single().jsonPrimitive.content)
        // Not on the form: left out, so the server keeps them.
        assertNull(body["addresses"])
        assertNull(body["birthday"])
    }

    @Test
    fun `the detail of a card shows its book, and deleting sends the etag`() = runTest {
        routes.on("GET /api/address-books", 200, BOOKS)
        routes.on("GET /api/address-books/contacts/c9", 200, REMOTE)
        val vm = ContactDetailViewModel(SavedStateHandle(mapOf("source" to "b1", "id" to "c9")), repository)
        val card = vm.state.until { it.card != null }.card!!
        assertEquals("Famille", card.bookName)
        assertFalse(card.readOnly)
        assertEquals(listOf("Rue du Lac 1\n1003 Lausanne\nSuisse"), card.addresses)
        assertEquals("3.2.", formatBirthday(card.birthday!!))

        routes.on("DELETE /api/address-books/contacts/c9", 200, """{"ok":true}""")
        vm.askDelete()
        assertTrue(vm.state.value.confirmDelete)
        vm.delete()
        vm.state.until { it.deleted }
        assertEquals("\"v1\"", routes.calls("DELETE /api/address-books/contacts/c9").single().requestUrl!!.queryParameter("etag"))
        // The detail does not load a card that is gone.
        assertEquals(1, routes.calls("GET /api/address-books/contacts/c9").size)
    }

    @Test
    fun `server errors map to French messages`() = runTest {
        routes.on("GET /api/address-books", 200, BOOKS)
        routes.on("GET /api/address-books/contacts/c9", 200, REMOTE)
        routes.on("DELETE /api/address-books/contacts/c9", 503, """{"error":"off","code":"carddav_read_only"}""")
        val vm = ContactDetailViewModel(SavedStateHandle(mapOf("source" to "b1", "id" to "c9")), repository)
        vm.state.until { it.card != null }
        vm.delete()
        assertEquals(ContactError.WritesOff, vm.state.until { !it.deleting && it.error != null }.error)
    }
}
