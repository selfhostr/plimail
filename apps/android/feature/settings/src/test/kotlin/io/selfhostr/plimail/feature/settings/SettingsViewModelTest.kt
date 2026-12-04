package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.SignaturesApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import java.time.Clock
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.network.ServerUrl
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

private fun account(id: String, muted: Boolean, error: String? = null) = """
    {"id":"$id","name":"Compte $id","email_address":"$id@exemple.ch","color":"#7da9ff","protocol":"imap",
     "imap_skip_tls_verify":false,"oauth_public_client":false,"include_in_unified_inbox":true,
     "notifications_muted":$muted,"notificationFolders":["INBOX"],"folder_mappings":{},"signature_enabled":true,
     "categorization_enabled":false,"auto_cc_addresses":[],"auto_bcc_addresses":[],"aliases":[],
     "sync_error":${error?.let { "\"$it\"" } ?: "null"}}
""".trimIndent()

class SettingsViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val session = StoredSession("https://mail.exemple.ch", "plmd_t", "d1", "noe")
    private val sessions = SessionRepository(InMemorySessionStore(session), mock.current).apply {
        restore()
        // restore() points the client at the stored address: back to the mock.
        mock.current.set(ServerUrl.parse(mock.server.url("/").toString())!!, "plmd_t")
    }

    @AfterEach
    fun close() = mock.close()

    private fun settings() = SettingsViewModel(sessions, mock.api<AuthApi>(), mock.api<AccountsApi>(), InMemoryAppearanceStore(ThemeMode.Dark), AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC()))

    @Test
    fun `the card and the counts come from the session and the server`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", false)},${account("b", true)}]")
        routes.on("GET /api/auth/devices", 200, """{"devices":[{"id":"d1","name":"Pixel 8","platform":"android","createdAt":"2026-12-01T10:00:00Z","current":true}]}""")
        val vm = settings()
        vm.refresh()
        val s = vm.state.until { it.accountCount != null && it.deviceCount != null }
        assertEquals("noe", s.username)
        assertEquals("mail.exemple.ch", s.server)
        assertEquals(2, s.accountCount)
        assertEquals(1, s.notifiedCount)
        assertEquals(1, s.deviceCount)
        assertEquals(ThemeMode.Dark, s.theme)
    }

    @Test
    fun `signing out revokes the device token, then forgets it, even when the server fails`() = runTest {
        routes.on("POST /api/auth/logout", 500, """{"error":"boom"}""")
        val vm = settings()
        vm.signOut()
        sessions.state.until { it is AuthState.SignedOut }
        val call = routes.calls("POST /api/auth/logout").single()
        assertEquals("Bearer plmd_t", call.getHeader("Authorization"))
        assertFalse(vm.state.until { !it.signingOut }.signingOut)
    }

    @Test
    fun `a notification switch saves notifications_muted only, and goes back on failure`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", false)}]")
        val vm = AccountsViewModel(mock.api<AccountsApi>())
        vm.state.until { it.accounts.isNotEmpty() }

        routes.on("PUT /api/accounts/a", 200, account("a", true).replace("\"aliases\":[],", ""))
        vm.setNotifications("a", on = false)
        vm.state.until { it.saving.isEmpty() && it.accounts.single().notificationsMuted }
        val body = Json.parseToJsonElement(routes.calls("PUT /api/accounts/a").single().body.readUtf8()).jsonObject
        assertEquals(setOf("notifications_muted"), body.keys)
        assertEquals("true", body["notifications_muted"]!!.jsonPrimitive.content)

        routes.reset("PUT /api/accounts/a")
        routes.on("PUT /api/accounts/a", 500, """{"error":"Failed"}""")
        vm.setNotifications("a", on = true)
        val failed = vm.state.until { it.saving.isEmpty() && it.error != null }
        assertTrue(failed.accounts.single().notificationsMuted)
        assertEquals(SettingsError.Save, failed.error)
    }

    @Test
    fun `a formatted signature keeps its HTML, only the name is sent`() = runTest {
        routes.on(
            "GET /api/signatures",
            200,
            """[{"id":"s1","name":"Pro","html":"<div><b>Noé</b></div><div><img src=\"/api/signature-images/x\"></div>","created_at":"2026-01-01T10:00:00Z","updated_at":"2026-01-01T10:00:00Z"}]""",
        )
        val vm = SignatureEditViewModel(SavedStateHandle(mapOf("id" to "s1")), mock.api<SignaturesApi>())
        val loaded = vm.state.until { !it.loading }
        assertFalse(loaded.editable)
        assertEquals("Noé", loaded.text)

        routes.on("PUT /api/signatures/s1", 200, """{"id":"s1","name":"Travail","html":"x","created_at":"2026-01-01T10:00:00Z","updated_at":"2026-01-01T10:00:00Z"}""")
        vm.onName(" Travail ")
        vm.save()
        vm.state.until { it.done }
        val body = Json.parseToJsonElement(routes.calls("PUT /api/signatures/s1").single().body.readUtf8()).jsonObject
        assertEquals("Travail", body["name"]!!.jsonPrimitive.content)
        assertNull(body["html"])
    }

    @Test
    fun `a new signature needs a name and is sent as HTML lines`() = runTest {
        val vm = SignatureEditViewModel(SavedStateHandle(), mock.api<SignaturesApi>())
        vm.onText("Noé\n\nPlimail <dev>")
        vm.save()
        assertEquals(SettingsError.NameRequired, vm.state.value.error)
        routes.on("POST /api/signatures", 201, """{"id":"s2","name":"Perso","html":"","created_at":"2026-01-01T10:00:00Z","updated_at":"2026-01-01T10:00:00Z"}""")
        vm.onName("Perso")
        vm.save()
        vm.state.until { it.done }
        val body = Json.parseToJsonElement(routes.calls("POST /api/signatures").single().body.readUtf8()).jsonObject
        assertEquals("<div>Noé</div><div><br></div><div>Plimail &lt;dev&gt;</div>", body["html"]!!.jsonPrimitive.content)
    }

    @Test
    fun `this device cannot be revoked here, another one can`() = runTest {
        routes.on(
            "GET /api/auth/devices",
            200,
            """{"devices":[{"id":"d2","name":"iPad","platform":"ios","createdAt":"2026-12-01T10:00:00Z","current":false,"lastUsedAt":"2026-12-02T10:00:00Z"},
            {"id":"d1","name":"Pixel 8","platform":"android","createdAt":"2026-12-01T10:00:00Z","current":true}]}""",
        )
        routes.on("DELETE /api/auth/devices/d2", 200, """{"ok":true}""")
        val vm = DevicesViewModel(mock.api<AuthApi>())
        val s = vm.state.until { it.devices.isNotEmpty() }
        assertEquals("d1", s.devices.first().id)
        vm.askRevoke(s.devices.first())
        assertNull(vm.state.value.confirm)
        vm.askRevoke(s.devices.last())
        vm.revoke()
        assertEquals(listOf("d1"), vm.state.until { it.revoking == null && it.devices.size == 1 }.devices.map { it.id })
    }
}
