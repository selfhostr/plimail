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
        val done = vm.state.until { it.saving.isEmpty() && it.accounts.single().notifications == "none" }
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
        vm.state.until { it.saving.isEmpty() && it.accounts.single().notifications == "all" }
        assertEquals("all", body("PUT /api/accounts/a")["notifications"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a refused change puts the server's value back and says so`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", "all", false)}]")
        val vm = AccountsViewModel(mock.api<AccountsApi>())
        vm.state.until { it.accounts.isNotEmpty() }
        routes.on("PUT /api/accounts/a", 500, """{"error":"Failed"}""")
        vm.setPlace("a", NotifyPlace.Phone, on = false)
        val failed = vm.state.until { it.saving.isEmpty() && it.error != null }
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
    fun `the Messagerie default is read, and a half is changed from the server's value`() = runTest {
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"all"}""")
        val vm = ChatDefaultViewModel(mock.api<AuthApi>(), mock.api<PreferencesJsonApi>())
        assertEquals("all", vm.state.until { it.choice != null }.choice)

        routes.reset("GET /api/auth/preferences")
        routes.on("GET /api/auth/preferences", 200, """{"chatNotifications":"computer"}""")
        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        vm.setPlace(NotifyPlace.Phone, on = true)
        vm.state.until { !it.saving && it.choice == "all" && routes.calls("PATCH /api/auth/preferences").isNotEmpty() }
        assertEquals("all", body("PATCH /api/auth/preferences")["chatNotifications"]!!.jsonPrimitive.content)
    }

    @Test
    fun `no default is shown as all, and an unreadable one cannot be changed`() = runTest {
        routes.on("GET /api/auth/preferences", 200, """{}""")
        val vm = ChatDefaultViewModel(mock.api<AuthApi>(), mock.api<PreferencesJsonApi>())
        assertEquals("all", vm.state.until { it.choice != null }.choice)

        routes.reset("GET /api/auth/preferences")
        routes.on("GET /api/auth/preferences", 500, """{"error":"x"}""")
        val broken = ChatDefaultViewModel(mock.api<AuthApi>(), mock.api<PreferencesJsonApi>())
        assertEquals(SettingsError.Load, broken.state.until { it.error != null }.error)
        broken.setPlace(NotifyPlace.Phone, on = false)
        assertTrue(routes.calls("PATCH /api/auth/preferences").isEmpty())
    }
}
