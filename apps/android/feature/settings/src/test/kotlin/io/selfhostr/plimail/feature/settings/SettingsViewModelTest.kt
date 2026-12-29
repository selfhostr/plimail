package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.MailSendApi
import io.selfhostr.plimail.api.endpoints.PushApi
import io.selfhostr.plimail.core.push.InMemoryPushStore
import io.selfhostr.plimail.core.push.PushRegistration
import io.selfhostr.plimail.core.push.PushState
import io.selfhostr.plimail.api.endpoints.SignaturesApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.KeptMove
import io.selfhostr.plimail.core.auth.KeptMoves
import io.selfhostr.plimail.core.auth.MoveHandler
import io.selfhostr.plimail.core.auth.MoveKind
import io.selfhostr.plimail.core.auth.MoveOriginal
import io.selfhostr.plimail.core.auth.MoveResumer
import io.selfhostr.plimail.core.network.CreateTimes
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import java.net.UnknownHostException
import io.selfhostr.plimail.core.auth.ConversationGrouping
import io.selfhostr.plimail.core.auth.InMemoryConversationGroupingPrefs
import io.selfhostr.plimail.core.auth.PreferencesJsonApi
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import java.time.Clock
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.ShareStore
import io.selfhostr.plimail.core.ui.share.SharedFile
import io.selfhostr.plimail.core.ui.share.SharedItem
import io.selfhostr.plimail.core.network.ServerUrl
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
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

    private val groupingPrefs = InMemoryConversationGroupingPrefs()
    private val grouping = ConversationGrouping(groupingPrefs, mock.api<AuthApi>(), mock.api<PreferencesJsonApi>())

    private fun settings(shares: ShareStore? = null) = SettingsViewModel(
        sessions, mock.api<AuthApi>(), mock.api<AccountsApi>(), InMemoryAppearanceStore(ThemeMode.Dark),
        AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC()), grouping, shares,
    )

    @Test
    fun `grouping by conversation is off by default and the switch saves groupByConversation`() = runTest {
        routes.on("PATCH /api/auth/preferences", 200, """{"ok":true}""")
        val vm = settings()
        assertFalse(vm.state.value.groupConversations)
        vm.setGroupConversations(true)
        assertTrue(vm.state.until { it.groupConversations }.groupConversations)
        assertTrue(groupingPrefs.grouped)
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            kotlinx.coroutines.withTimeout(5_000) { while (routes.calls("PATCH /api/auth/preferences").isEmpty()) kotlinx.coroutines.delay(10) }
        }
        val body = Json.parseToJsonElement(routes.calls("PATCH /api/auth/preferences").single().body.readUtf8()).jsonObject
        assertEquals("true", body["groupByConversation"]!!.jsonPrimitive.content)
        assertTrue(grouping.grouped.value)
    }

    @Test
    fun `the accounts, the server and the device count come from the session and the server`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("a", false)},${account("b", true)}]")
        routes.on("GET /api/auth/devices", 200, """{"devices":[{"id":"d1","name":"Pixel 8","platform":"android","createdAt":"2026-12-01T10:00:00Z","current":true}]}""")
        routes.on("GET /api/auth/sessions", 200, """{"sessions":[$browser]}""")
        val vm = settings()
        vm.refresh()
        val s = vm.state.until { it.accounts != null && it.deviceCount != null }
        assertEquals("mail.exemple.ch", s.server)
        assertEquals(listOf("a@exemple.ch", "b@exemple.ch"), s.accounts!!.map { it.email })
        // Appareils connectés: one app and one browser.
        assertEquals(2, s.deviceCount)
        assertEquals(ThemeMode.Dark, s.theme)
    }

    @Test
    fun `the time format is read from the preferences, saved there, and goes back when the server refuses`() = runTest {
        routes.on("GET /api/auth/preferences", 200, """{"timeFormat":"24"}""")
        routes.on("PATCH /api/auth/preferences", 200, """{}""")
        val clock = io.selfhostr.plimail.core.ui.TimeFormatStore()
        val vm = AppearanceViewModel(InMemoryAppearanceStore(ThemeMode.Dark), mock.api<AuthApi>(), clock)
        assertEquals(TimeFormat.TwentyFourHour, vm.state.until { it.timeFormat != null }.timeFormat)
        // Mail and Agenda follow the account's clock, then each choice.
        assertEquals(TimeFormat.TwentyFourHour, clock.format.value)
        vm.select(TimeFormat.TwelveHour)
        assertEquals(TimeFormat.TwelveHour, vm.state.value.timeFormat)
        assertEquals(TimeFormat.TwelveHour, clock.format.value)
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            kotlinx.coroutines.withTimeout(5_000) { while (routes.calls("PATCH /api/auth/preferences").isEmpty()) kotlinx.coroutines.delay(10) }
        }
        val body = Json.parseToJsonElement(routes.calls("PATCH /api/auth/preferences").single().body.readUtf8()).jsonObject
        assertEquals("12", body["timeFormat"]!!.jsonPrimitive.content)

        routes.reset("PATCH /api/auth/preferences")
        routes.on("PATCH /api/auth/preferences", 500, """{"error":"boom"}""")
        vm.select(TimeFormat.Auto)
        val back = vm.state.until { it.error != null }
        assertEquals(TimeFormat.TwelveHour, back.timeFormat)
        assertEquals(TimeFormat.TwelveHour, clock.format.value)
    }

    @Test
    fun `an unknown or missing time format is the phone's`() {
        assertEquals(TimeFormat.Auto, TimeFormat.of(null))
        assertEquals(TimeFormat.Auto, TimeFormat.of("13"))
        assertEquals(TimeFormat.TwelveHour, TimeFormat.of("12"))
        assertEquals("2:30 PM", TimeFormat.Auto.example(phone24 = false))
        assertEquals("14:30", TimeFormat.TwentyFourHour.example(phone24 = false))
    }

    @Test
    fun `the quiet hours are read, then saved whole with this phone's zone, back on failure`() = runTest {
        routes.on("GET /api/auth/preferences", 200, """{"quietHours":{"enabled":false,"start":"21:30","end":"06:45","days":[1,2,3,4,5],"timezone":"Europe/Paris"}}""")
        routes.on("PATCH /api/auth/preferences", 200, """{}""")
        val vm = QuietHoursViewModel(mock.api<AuthApi>())
        val read = vm.state.until { it.loaded }.hours
        assertEquals("21:30", read.start)
        assertEquals(listOf(1, 2, 3, 4, 5), read.days)
        vm.setEnabled(true)
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            kotlinx.coroutines.withTimeout(5_000) { while (routes.calls("PATCH /api/auth/preferences").isEmpty()) kotlinx.coroutines.delay(10) }
        }
        val body = Json.parseToJsonElement(routes.calls("PATCH /api/auth/preferences").single().body.readUtf8()).jsonObject["quietHours"]!!.jsonObject
        assertEquals("true", body["enabled"]!!.jsonPrimitive.content)
        assertEquals("06:45", body["end"]!!.jsonPrimitive.content)
        assertEquals(java.time.ZoneId.systemDefault().id, body["timezone"]!!.jsonPrimitive.content)

        routes.reset("PATCH /api/auth/preferences")
        routes.on("PATCH /api/auth/preferences", 500, """{"error":"boom"}""")
        vm.setStart("23:00")
        val back = vm.state.until { it.error != null }
        assertEquals("21:30", back.hours.start)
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
    fun `signing out deletes the waiting shares at once, a session refused by the server keeps them`() = runTest {
        val dir = java.nio.file.Files.createTempDirectory("shares").toFile()
        val shares = ShareStore(dir)
        fun share(owner: String): String = shares.newId().also { id ->
            shares.file(id, "f0").writeText("abc")
            shares.save(SharedItem(id, 1, files = listOf(SharedFile("f0", "a.txt", "text/plain", 3)), owner = owner, outgoing = Outgoing("Léa", "c1", waiting = true)))
        }
        val owner = sessions.state.value.shareOwner!!
        val kept = share(owner)
        routes.on("GET /api/auth/devices", 401, """{"error":"no","code":"invalid_token"}""")
        val vm = settings(shares)
        assertEquals(1, vm.state.until { it.waitingShares > 0 }.waitingShares)
        vm.refresh()
        sessions.state.until { it is AuthState.SignedOut }
        assertTrue(shares.file(kept, "f0").isFile)

        sessions.signedIn(session)
        mock.current.set(ServerUrl.parse(mock.server.url("/").toString())!!, "plmd_t")
        routes.on("POST /api/auth/logout", 200, """{"ok":true}""")
        val other = share("https://mail.exemple.ch|lea")
        vm.signOut()
        // Before the server answers.
        assertEquals(listOf(other), shares.items.value.map { it.id })
        assertEquals(listOf(other), dir.list().orEmpty().toList())
        sessions.state.until { it is AuthState.SignedOut }
        vm.state.until { !it.signingOut }
        dir.deleteRecursively()
    }

    @Test
    fun `what is being moved and cannot end is asked about, and only a sign-out anyway erases it`() = runTest {
        routes.on("POST /api/auth/logout", 200, """{"ok":true}""")
        val kept = KeptMoves(owner = { sessions.state.value.shareOwner })
        val lock = AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = kept)
        val offline = object : MoveHandler {
            override val kind = MoveKind.Event
            override suspend fun read(original: MoveOriginal) = throw UnknownHostException("off")
            override suspend fun create(content: JsonElement, key: String, again: Boolean) = error("nothing is known")
            override fun tell(move: KeptMove) = Unit
            override fun over(move: String, made: Boolean) = Unit
        }
        val resumer = MoveResumer(kept, sessions, lock, { true }, CreateTimes(0, emptyList()), setOf(offline), TestNetwork())
        assertTrue(kept.hold("m"))
        assertTrue(kept.put(KeptMove("m", sessions.state.value.shareOwner!!, MoveKind.Event, "Lunch", 1, MoveOriginal("e"), JsonPrimitive("x"), null)))
        kept.release("m")
        val vm = SettingsViewModel(
            sessions, mock.api<AuthApi>(), mock.api<AccountsApi>(), InMemoryAppearanceStore(ThemeMode.Dark), lock, grouping, moves = resumer,
        )
        // « Se déconnecter », then « Réessayer ».
        repeat(2) {
            vm.signOut()
            val asked = vm.state.until { it.movesAtStake.isNotEmpty() }
            assertEquals(listOf("Lunch"), asked.movesAtStake)
            assertFalse(asked.signingOut)
        }
        vm.stay()
        assertTrue(vm.state.value.movesAtStake.isEmpty())
        assertTrue(sessions.session != null && routes.calls("POST /api/auth/logout").isEmpty())
        assertEquals(1, kept.countAtStake())
        vm.signOut(anyway = true)
        sessions.state.until { it is AuthState.SignedOut }
        assertEquals(0, kept.countAtStake())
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
        val vm = SignatureEditViewModel(SavedStateHandle(mapOf("id" to "s1")), mock.api<SignaturesApi>(), mock.api<MailSendApi>())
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
        val vm = SignatureEditViewModel(SavedStateHandle(), mock.api<SignaturesApi>(), mock.api<MailSendApi>())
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

    private val browser = """{"id":"0123456789abcdef0123456789abcdef","current":false,"createdAt":"2026-12-01T09:00:00Z",
        "lastSeenAt":"2026-12-03T09:00:00Z","ip":"203.0.113.7",
        "userAgent":"Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"}"""
    private val devices = """{"devices":[{"id":"d2","name":"iPad","platform":"ios","createdAt":"2026-12-01T10:00:00Z","current":false,"lastUsedAt":"2026-12-02T10:00:00Z"},
        {"id":"d1","name":"Pixel 8","platform":"android","createdAt":"2026-12-01T10:00:00Z","current":true}]}"""

    @Test
    fun `this device cannot be revoked here, another device and a browser can`() = runTest {
        routes.on("GET /api/auth/devices", 200, devices)
        routes.on("GET /api/auth/sessions", 200, """{"sessions":[$browser]}""")
        routes.on("DELETE /api/auth/devices/d2", 200, """{"ok":true}""")
        routes.on("DELETE /api/auth/sessions/0123456789abcdef0123456789abcdef", 200, """{"ok":true}""")
        routes.on("GET /api/push/devices", 200, """{"devices":[]}""")
        val vm = DevicesViewModel(mock.api<AuthApi>(), mock.api<PushApi>(), InMemoryPushStore(), SavedStateHandle())
        val s = vm.state.until { it.devices.isNotEmpty() && it.sessions.isNotEmpty() }
        assertEquals("d1", s.devices.first().id)
        assertFalse(s.afterRefusal)
        vm.askRevoke(RevokeTarget.Device(s.devices.first()))
        assertNull(vm.state.value.confirm)
        vm.askRevoke(RevokeTarget.Device(s.devices.last()))
        vm.revoke()
        assertEquals(listOf("d1"), vm.state.until { it.revoking == null && it.devices.size == 1 }.devices.map { it.id })
        vm.askRevoke(RevokeTarget.Session(s.sessions.single()))
        vm.revoke()
        assertTrue(vm.state.until { it.revoking == null && it.sessions.isEmpty() }.error == null)
        assertEquals(1, routes.calls("DELETE /api/auth/sessions/0123456789abcdef0123456789abcdef").size)
        // Only this phone is left: nothing for "Déconnecter les autres".
        vm.askRevoke(RevokeTarget.Others)
        assertNull(vm.state.value.confirm)
    }

    private fun push(id: String, platform: String, last: String?) =
        """{"id":"$id","platform":"$platform","deviceTokenId":null,"appVersion":"1.4.0","locale":"fr","previews":false,
        "createdAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-01T10:00:00Z","lastPushAt":${last?.let { '"' + it + '"' }}}"""

    @Test
    fun `push installs are listed, this phone's is kept and another one can be removed`() = runTest {
        routes.on("GET /api/auth/devices", 200, devices)
        routes.on("GET /api/auth/sessions", 200, """{"sessions":[]}""")
        routes.on("GET /api/push/devices", 200, """{"devices":[${push("p1", "android", null)},${push("p2", "ios", "2026-12-02T10:00:00Z")}]}""")
        routes.on("DELETE /api/push/devices/p2", 200, """{"ok":true}""")
        val own = PushState.fresh().copy(registration = PushRegistration("s", "f", "r", "t", installId = "p1", previews = false))
        val vm = DevicesViewModel(mock.api<AuthApi>(), mock.api<PushApi>(), InMemoryPushStore(own), SavedStateHandle())
        val s = vm.state.until { it.pushDevices.size == 2 }
        assertEquals("p1", s.ownPushId)
        vm.askRevoke(RevokeTarget.Push(s.pushDevices.first { it.id == "p1" }))
        assertNull(vm.state.value.confirm)
        vm.askRevoke(RevokeTarget.Push(s.pushDevices.first { it.id == "p2" }))
        vm.revoke()
        assertEquals(listOf("p1"), vm.state.until { it.revoking == null && it.pushDevices.size == 1 }.pushDevices.map { it.id })
        assertEquals(1, routes.calls("DELETE /api/push/devices/p2").size)
        assertEquals(0, routes.calls("DELETE /api/push/devices/p1").size)
    }

    @Test
    fun `sign out the others keeps this phone, after a refused QR sign-in`() = runTest {
        routes.on("GET /api/auth/devices", 200, devices)
        routes.on("GET /api/auth/sessions", 200, """{"sessions":[$browser]}""")
        routes.on("POST /api/auth/sessions/revoke-others", 200, """{"ok":true,"revoked":2}""")
        routes.on("GET /api/push/devices", 200, """{"devices":[]}""")
        val vm = DevicesViewModel(mock.api<AuthApi>(), mock.api<PushApi>(), InMemoryPushStore(), SavedStateHandle(mapOf("afterRefusal" to true)))
        assertTrue(vm.state.until { it.loaded }.afterRefusal)
        vm.askRevoke(RevokeTarget.Others)
        assertEquals(RevokeTarget.Others, vm.state.value.confirm)
        vm.revoke()
        val s = vm.state.until { it.revokedOthers != null }
        assertEquals(2, s.revokedOthers)
        assertEquals(listOf("d1"), s.devices.map { it.id })
        assertTrue(s.sessions.isEmpty())
        assertFalse(s.hasOthers)
        assertEquals(1, routes.calls("POST /api/auth/sessions/revoke-others").size)
    }

    @Test
    fun `a session already gone reloads the list`() = runTest {
        routes.on("GET /api/auth/devices", 200, devices)
        routes.on("GET /api/auth/sessions", 200, """{"sessions":[$browser]}""")
        routes.on("GET /api/auth/sessions", 200, """{"sessions":[]}""")
        routes.on("DELETE /api/auth/sessions/0123456789abcdef0123456789abcdef", 404, """{"error":"Session not found"}""")
        routes.on("GET /api/push/devices", 200, """{"devices":[]}""")
        val vm = DevicesViewModel(mock.api<AuthApi>(), mock.api<PushApi>(), InMemoryPushStore(), SavedStateHandle())
        val s = vm.state.until { it.sessions.isNotEmpty() }
        vm.askRevoke(RevokeTarget.Session(s.sessions.single()))
        vm.revoke()
        val after = vm.state.until { !it.loading && it.sessions.isEmpty() }
        assertEquals(2, routes.calls("GET /api/auth/sessions").size)
        assertNull(after.revoking)
    }

    @Test
    fun `browser and system from a User-Agent`() {
        assertEquals("Firefox" to "Linux", describeUserAgent("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"))
        assertEquals(
            "Edge" to "Windows",
            describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"),
        )
        assertEquals(
            "Chrome" to "Android",
            describeUserAgent("Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"),
        )
        assertEquals(
            "Safari" to "macOS",
            describeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"),
        )
        assertEquals(
            "Safari" to "iOS",
            describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"),
        )
        assertEquals(null to null, describeUserAgent(null))
        assertEquals(null to null, describeUserAgent("curl/8.0"))
    }
}
