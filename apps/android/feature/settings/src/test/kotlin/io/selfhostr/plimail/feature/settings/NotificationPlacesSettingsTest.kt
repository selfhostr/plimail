package io.selfhostr.plimail.feature.settings

import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.PreferencesJsonApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private fun account(id: String, notifications: String?, muted: Boolean) = """
    {"id":"$id","name":"Compte $id","email_address":"$id@exemple.ch","color":"#7da9ff","protocol":"imap",
     "imap_skip_tls_verify":false,"oauth_public_client":false,"include_in_unified_inbox":true,
     "notifications_muted":$muted,${notifications?.let { "\"notifications\":\"$it\"," } ?: ""}"notificationFolders":["INBOX"],
     "folder_mappings":{},"signature_enabled":true,"categorization_enabled":false,"auto_cc_addresses":[],
     "auto_bcc_addresses":[],"aliases":[],"sync_error":null}
""".trimIndent()

class NotificationPlacesSettingsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)

    @AfterEach
    fun close() = mock.close()

    /** Waits (real time) until [n] calls reached [route] and were answered. */
    private suspend fun calls(route: String, n: Int) = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
        kotlinx.coroutines.withTimeout(5_000) { while (routes.calls(route).size < n) kotlinx.coroutines.delay(10) }
        kotlinx.coroutines.delay(300)
    }

    private fun body(route: String, n: Int = 0) =
        Json.parseToJsonElement(routes.calls(route)[n].body.readUtf8()).jsonObject

    @Test
    fun `the phone's switch starts from what the server holds now, not from what the screen showed`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", "all", false)}]")
        val vm = AccountsViewModel(mock.api<AccountsApi>())
        val shown = vm.state.until { it.accounts.isNotEmpty() }
        assertTrue(shown.byPlace)

        // Meanwhile the computer was switched off elsewhere: the server holds `phone`.
        routes.reset("GET /api/accounts")
        routes.on("GET /api/accounts", 200, "[${account("a", "phone", false)}]")
        routes.on("PUT /api/accounts/a", 200, account("a", "none", true).replace("\"aliases\":[],", ""))
        vm.setPlace("a", NotifyPlace.Phone, on = false)
        calls("PUT /api/accounts/a", 1)
        val done = vm.state.until { it.accounts.single().notifications == "none" }
        assertTrue(done.accounts.single().notificationsMuted)
        val sent = body("PUT /api/accounts/a")
        assertEquals(setOf("notifications"), sent.keys)
        assertEquals("none", sent["notifications"]!!.jsonPrimitive.content)
    }

    @Test
    fun `switching the phone on keeps the computer`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", "computer", false)}]")
        val vm = AccountsViewModel(mock.api<AccountsApi>())
        vm.state.until { it.accounts.isNotEmpty() }
        routes.on("PUT /api/accounts/a", 200, account("a", "all", false).replace("\"aliases\":[],", ""))
        vm.setPlace("a", NotifyPlace.Phone, on = true)
        calls("PUT /api/accounts/a", 1)
        vm.state.until { it.accounts.single().notifications == "all" }
        assertEquals("all", body("PUT /api/accounts/a")["notifications"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a refused change puts the server's value back and says so`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", "all", false)}]")
        val vm = AccountsViewModel(mock.api<AccountsApi>())
        vm.state.until { it.accounts.isNotEmpty() }
        routes.on("PUT /api/accounts/a", 500, """{"error":"Failed"}""")
        vm.setPlace("a", NotifyPlace.Phone, on = false)
        val failed = vm.state.until { it.error != null && it.accounts.single().notifications == "all" }
        assertEquals("all", failed.accounts.single().notifications)
        assertEquals(SettingsError.Save, failed.error)
    }

    @Test
    fun `an older server keeps today's single switch and sends notifications_muted only`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", null, false)}]")
        val vm = AccountsViewModel(mock.api<AccountsApi>())
        val shown = vm.state.until { it.accounts.isNotEmpty() }
        assertFalse(shown.byPlace)
        assertNull(shown.accounts.single().notifications)
        routes.on("PUT /api/accounts/a", 200, account("a", null, true).replace("\"aliases\":[],", ""))
        vm.setPlace("a", NotifyPlace.Phone, on = false)
        vm.state.until { it.saving.isEmpty() && it.accounts.single().notificationsMuted }
        assertEquals(setOf("notifications_muted"), body("PUT /api/accounts/a").keys)
    }

    @Test
    fun `two quick taps on an account both count and an older list never undoes them`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", "all", false)}]")
        val vm = AccountsViewModel(mock.api<AccountsApi>())
        vm.state.until { it.accounts.isNotEmpty() }
        routes.on("PUT /api/accounts/a", 200, account("a", "none", true).replace("\"aliases\":[],", ""))
        vm.setPlace("a", NotifyPlace.Phone, on = false)
        vm.setPlace("a", NotifyPlace.Computer, on = false)
        assertEquals("none", vm.state.value.accounts.single().notifications)
        // A list read while the writes wait is older than the screen.
        vm.load()
        calls("PUT /api/accounts/a", 2)
        assertEquals("none", vm.state.value.accounts.single().notifications)
    }

    private fun chatVm() = ChatDefaultViewModel(mock.api<AuthApi>(), mock.api<PreferencesJsonApi>(), mock.api<ChatPlacesApi>())

    private fun conv(id: String, name: String, notifications: String?, hidden: Boolean = false) =
        """{"id":"$id","kind":"team","name":"$name",${notifications?.let { "\"notifications\":\"$it\"," } ?: ""}"hidden":$hidden}"""

    @Test
    fun `the Messagerie default is read, and a half is changed from the server's value`() = runTest {
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o"}}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[]}""")
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"all"}""")
        val vm = chatVm()
        val first = vm.state.until { it.choice != null }
        assertTrue(first.member && first.hasKey)

        routes.reset("GET /api/auth/preferences")
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"computer"}""")
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"all"}""")
        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        vm.setPlace(NotifyPlace.Phone, on = true)
        calls("PATCH /api/auth/preferences", 1)
        vm.state.until { it.choice == "all" }
        assertEquals("all", body("PATCH /api/auth/preferences")["chatNotifications"]!!.jsonPrimitive.content)
    }

    @Test
    fun `two quick taps both count, one after the other`() = runTest {
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o"}}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[]}""")
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"all"}""")
        val vm = chatVm()
        vm.state.until { it.choice != null }
        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        vm.setPlace(NotifyPlace.Phone, on = false)
        vm.setPlace(NotifyPlace.Computer, on = false)
        // Shown at once, both.
        assertEquals("none", vm.state.value.choice)
        calls("PATCH /api/auth/preferences", 2)
        assertEquals("computer", body("PATCH /api/auth/preferences", 0)["chatNotifications"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a refusal puts the default and the conversations that followed it back`() = runTest {
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o"}}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conv("c1", "general", "all")}]}""")
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"all"}""")
        val vm = chatVm()
        vm.state.until { it.choice != null && it.conversations.isNotEmpty() }
        routes.on("PATCH /api/auth/preferences", 500, """{"error":"x"}""")
        vm.setPlace(NotifyPlace.Phone, on = false)
        val back = vm.state.until { it.error != null && it.choice == "all" && it.conversations.single().choice == "all" }
        assertEquals(SettingsError.Save, back.error)
    }

    @Test
    fun `nobody outside an organisation sees the Messagerie, and a server without the default does not show it`() = runTest {
        routes.on("GET /api/chat/me", 200, """{"org":null}""")
        routes.on("GET /api/auth/preferences", 200, """{}""")
        val none = chatVm()
        kotlinx.coroutines.delay(300)
        assertFalse(chatPlacesView(none.state.value, accountsKnowPlaces = true).show)

        // A member, a server that dropped the key and whose accounts do not say their places: no default, no line.
        routes.reset("GET /api/chat/me")
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o"}}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[${conv("c1", "general", null)}]}""")
        val old = chatVm()
        val s = old.state.until { it.member && it.conversations.isNotEmpty() }
        val view = chatPlacesView(s, accountsKnowPlaces = false)
        assertFalse(view.show)
        assertTrue(chatPlacesView(s, accountsKnowPlaces = true).show)
    }

    @Test
    fun `the conversations that differ from the default are listed, the touched ones stay`() {
        val all = listOf(
            PlacesConversation("a", "a", true, "all", false, true),
            PlacesConversation("b", "b", true, "none", false, true),
            PlacesConversation("c", "c", true, "phone", true, true),
        )
        assertEquals(listOf("b"), exceptions(all, "all", emptySet()).map { it.id })
        assertEquals(listOf("a", "b"), exceptions(all, "all", setOf("a")).map { it.id })
        val state = ChatDefaultUiState(member = true, choice = "all", hasKey = true, conversations = all)
        val v = chatPlacesView(state, accountsKnowPlaces = false)
        assertEquals(listOf("b"), v.lines.map { it.id })
        assertEquals(2, v.all)
        assertTrue(v.moreButton)
        assertEquals(listOf("a", "b"), chatPlacesView(state.copy(showAll = true), false).lines.map { it.id })
    }
}
