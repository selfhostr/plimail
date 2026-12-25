package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModelStore
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.OauthApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.auth.Uptime
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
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
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource
import java.time.Clock

private const val STATUS = "GET /api/integrations/status"
private const val DISCOVER = "POST /api/accounts/autodiscover"
private const val START = "POST /api/oauth/microsoft/device"
private const val CHECK = "POST /api/oauth/microsoft/device/f1/check"
private const val CANCEL = "DELETE /api/oauth/microsoft/device/f1"
private const val RECONNECT = "POST /api/accounts/acc/reconnect"
private const val PENDING = """{"status":"pending","retryAfter":5}"""
private const val DONE = """{"status":"done","accountId":"acc","email":"lea@outlook.com","created":true}"""
private const val USER_CODE = "ABCD1234"

/**
 * Adding an account and signing one in again, against a scripted server: no Microsoft app exists yet. The delays run
 * on the test's clock, so a wait of some seconds between two checks takes no time.
 */
class AccountSignInViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val serverUrl = mock.server.url("/").toString()
    private val sessions = SessionRepository(InMemorySessionStore(), mock.current).apply {
        signedIn(StoredSession(serverUrl, "plmd_t", "d1", "noe"))
    }
    private val appLock = AppLock(InMemoryLockPrefs(), sessions, mock.api<AuthApi>(), Clock.systemUTC())
    private val store = ViewModelStore()
    private var screens = 0
    private val changed = AccountsChanged()

    @AfterEach
    fun close() {
        store.clear()
        mock.close()
    }

    private fun screen(accountId: String? = null, handle: SavedStateHandle = SavedStateHandle(mapOf("accountId" to accountId))) =
        AccountSignInViewModel(
            handle, mock.api<AccountsApi>(), mock.api<AccountReconnectApi>(), mock.api<OauthApi>(), sessions, appLock,
            Uptime { main.dispatcher.scheduler.currentTime }, changed, mock.api<IntegrationsStatusApi>(),
        ).also { store.put("vm${screens++}", it) }

    private fun found(extra: String, oauth: String? = null) = """
        {"source":"ispdb","domain":"exemple.ch","imap":{"host":"imap.exemple.ch","port":993,"tls":"SSL"},
         "smtp":{"host":"smtp.exemple.ch","port":587,"tls":"STARTTLS"},"username":"lea","smtpUsername":null,
         "oauth":${oauth?.let { "\"$it\"" }},"caldavUrl":null$extra}
    """.trimIndent()

    private fun outlook(signIn: String = "code", kind: String = "personal") =
        found(""","provider":"microsoft","oauthAvailable":false,"signIn":"$signIn","microsoftAccount":"$kind"""", oauth = "microsoft")

    private fun code(page: String = "https://www.microsoft.com/link", expiresIn: Int = 900) =
        """{"id":"f1","userCode":"$USER_CODE","verificationUri":"$page","expiresIn":$expiresIn,"interval":5}"""

    private fun account(id: String, email: String, extra: String) = """
        {"id":"$id","name":"Compte","email_address":"$email","color":"#7da9ff","protocol":"imap",
         "imap_host":"imap.gmail.com","imap_port":993,"imap_tls":true,"smtp_host":"smtp.gmail.com","smtp_port":587,
         "smtp_tls":"STARTTLS","auth_user":"$email","imap_skip_tls_verify":false,"oauth_public_client":false,
         "include_in_unified_inbox":true,"notifications_muted":false,"notificationFolders":["INBOX"],"folder_mappings":{},
         "signature_enabled":true,"categorization_enabled":false,"auto_cc_addresses":[],"auto_bcc_addresses":[],"aliases":[]$extra}
    """.trimIndent()

    private fun outlookServer(vararg checks: Pair<Int, String>) {
        routes.on(DISCOVER, 200, outlook())
        routes.on(START, 200, code())
        checks.forEach { (status, body) -> routes.on(CHECK, status, body) }
        routes.on(CANCEL, 200, """{"ok":true}""")
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"connected"}""")
    }

    private fun AccountSignInViewModel.type(email: String): AccountSignInViewModel = apply {
        choose(Provider.Other)
        editEmail(email)
        next()
    }

    /**
     * The window is shown again once a step that is not secret has replaced the secret one: the flag follows the step, so
     * this waits for that event (the flow of the lock), not for time.
     */
    private suspend fun assertNotSecure() = withContext(Dispatchers.Default) {
        withTimeout(5_000) { appLock.secure.first { !it } }
        assertFalse(appLock.secureNow())
    }

    private suspend inline fun <reified T : SignInStep> AccountSignInViewModel.step(crossinline test: (T) -> Boolean = { true }): T =
        (state.until { s -> (s.step as? T)?.let { test(it) } == true }.step as T).also { settled(it) }

    /** The model shows a step, then hides or frees the window, on another thread: a busy machine reads in between. */
    private suspend fun settled(step: SignInStep) = withContext(Dispatchers.Default) {
        withTimeoutOrNull(1_000) { while (appLock.secureNow() != (step is SignInStep.Code || step is SignInStep.Password)) delay(5) }
    }

    private suspend fun called(route: String, times: Int = 1) = withContext(Dispatchers.Default) {
        withTimeout(5_000) { while (routes.calls(route).size < times) delay(10) }
    }

    // Who hosts the mailbox

    private fun status(google: Boolean = false, microsoft: Boolean = false) =
        routes.on(STATUS, 200, """{"microsoft":{"configured":$microsoft},"google":{"configured":$google,"signIn":$google}}""")

    @Test
    fun `Microsoft gives the code at once, with no address, and says who signed in`() = runTest {
        outlookServer(200 to DONE)
        status()
        val vm = screen()
        assertEquals(SignInStep.Choice(), vm.state.value.step)
        vm.front(false)
        vm.choose(Provider.Microsoft)
        vm.step<SignInStep.Code>()
        val s = vm.state.until { it.microsoft365 != null }
        assertEquals(false, s.microsoft365)
        assertTrue(s.asksWork)
        assertEquals("{}", routes.calls(START).single().body.readUtf8())
        assertTrue(routes.calls(DISCOVER).isEmpty())
        vm.front(true)
        assertEquals(SignInStep.Done("lea@outlook.com", repaired = false), vm.step<SignInStep.Done>())
    }

    @Test
    fun `a Microsoft account that was there already is said to be renewed, not new`() = runTest {
        outlookServer(200 to DONE.replace("true", "false"))
        val vm = screen()
        vm.choose(Provider.Microsoft)
        assertTrue(vm.step<SignInStep.Done>().repaired)
    }

    @Test
    fun `Back from the code cancels the wait and returns to the choice`() = runTest {
        outlookServer(200 to PENDING)
        val vm = screen()
        vm.front(false)
        vm.choose(Provider.Microsoft)
        vm.step<SignInStep.Code>()
        assertTrue(vm.back())
        assertEquals(SignInStep.Choice(), vm.state.value.step)
        assertFalse(appLock.secureNow())
        called(CANCEL)
        vm.front(true)
        delay(60_000)
        assertTrue(routes.calls(CHECK).isEmpty())
        assertFalse(vm.back())
    }

    @Test
    fun `a work account goes to the web when the server has its app, and the code is cancelled`() = runTest {
        outlookServer(200 to PENDING)
        status(microsoft = true)
        val vm = screen()
        vm.front(false)
        vm.choose(Provider.Microsoft)
        vm.step<SignInStep.Code>()
        assertEquals(true, vm.state.until { it.microsoft365 != null }.microsoft365)
        vm.useMicrosoft365()
        assertEquals(Provider.Microsoft, vm.step<SignInStep.OnWeb>().provider)
        called(CANCEL)
        vm.back()
        assertEquals(SignInStep.Choice(), vm.state.value.step)
    }

    @ParameterizedTest
    @CsvSource("409,not_configured", "404,")
    fun `a server without the code asks for the address, and does not go round in circles`(status: Int, code: String?) = runTest {
        routes.on(START, status, if (code == null) """{"error":"no"}""" else """{"error":"no","code":"$code"}""")
        routes.on(DISCOVER, 200, outlook())
        val vm = screen()
        vm.choose(Provider.Microsoft)
        vm.step<SignInStep.Address>()
        vm.editEmail("lea@outlook.com")
        vm.next()
        assertEquals(SignInFailure.NotConfigured, vm.step<SignInStep.Failed>().why)
        assertFalse(vm.state.value.asksWork)
        vm.back()
        assertEquals(SignInStep.Address(), vm.state.value.step)
        vm.back()
        assertEquals(SignInStep.Choice(), vm.state.value.step)
    }

    @ParameterizedTest
    @CsvSource("200", "404", "500")
    fun `Google asks for the address and the app password on one screen`(status: Int) = runTest {
        if (status == 200) status() else routes.on(STATUS, status, """{"error":"no"}""")
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":false,"code":"auth_failed","error":"x"},"smtp":null}""")
        val vm = screen()
        vm.choose(Provider.Google)
        assertTrue(vm.step<SignInStep.Password>().google)
        vm.edit { it.copy(email = " Lea@Entreprise.ch", password = "abcd efgh ijkl mnop") }
        vm.submit()
        assertEquals(SettingsError.GoogleRefused, vm.step<SignInStep.Password> { it.error != null }.error)
        val sent = Json.parseToJsonElement(routes.calls("POST /api/accounts/test").single().body.readUtf8()).jsonObject
        assertEquals("lea@entreprise.ch", sent["email_address"]!!.jsonPrimitive.content)
        assertEquals("lea@entreprise.ch", sent["auth_user"]!!.jsonPrimitive.content)
        assertEquals("imap.gmail.com", sent["imap_host"]!!.jsonPrimitive.content)
        assertTrue(routes.calls(DISCOVER).isEmpty())
        vm.back()
        assertEquals(SignInStep.Choice(), vm.state.value.step)
        assertEquals("lea@entreprise.ch", vm.state.value.email)
    }

    @Test
    fun `Google goes to the web when the server has its own app`() = runTest {
        status(google = true)
        val vm = screen()
        vm.choose(Provider.Google)
        assertEquals(Provider.Google, vm.step<SignInStep.OnWeb>().provider)
    }

    @Test
    fun `an Outlook address typed under Google goes Microsoft's way, and its password nowhere`() = runTest {
        outlookServer(200 to PENDING)
        status()
        val vm = screen()
        vm.front(false)
        vm.choose(Provider.Google)
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(email = "lea@outlook.com", password = "secret-de-lea") }
        vm.submit()
        vm.step<SignInStep.Code>()
        assertTrue(vm.state.value.byAddress)
        assertTrue(routes.requests.none { it.body.clone().readUtf8().contains("secret-de-lea") })
        vm.back()
        assertEquals(SignInStep.Address(), vm.state.value.step)
    }

    @Test
    fun `only the other providers' own domains are not Google's`() {
        listOf("a@outlook.fr", "a@hotmail.co.uk", "a@live.com", "a@msn.com", "a@yahoo.fr", "a@icloud.com", "a@me.com", "a@proton.me", "a@pm.me")
            .forEach { assertTrue(notGoogles(it)) { it } }
        listOf("a@gmail.com", "a@entreprise.ch", "a@acme.com", "a@outlooks.ch", "a@home.com", "live@gmail.com").forEach { assertFalse(notGoogles(it)) { it } }
    }

    // The address

    @Test
    fun `an address without an at sign asks nothing`() = runTest {
        val vm = screen().type("lea")
        assertEquals(AddressError.Invalid, vm.step<SignInStep.Address>().error)
        assertTrue(routes.requests.isEmpty())
        vm.editEmail("lea@")
        assertNull(vm.step<SignInStep.Address>().error)
    }

    @ParameterizedTest
    @CsvSource("400,Invalid", "429,TooMany", "423,Locked", "401,SessionEnded")
    fun `a refused address is said where it is typed`(status: Int, error: AddressError) = runTest {
        routes.on(DISCOVER, status, """{"error":"no"}""")
        val vm = screen().type(" lea@exemple.ch ")
        assertEquals(error, vm.step<SignInStep.Address> { !it.busy }.error)
        assertEquals("""{"email":"lea@exemple.ch"}""", routes.calls(DISCOVER).single().body.readUtf8())
    }

    @Test
    fun `an address is sent clean, in small letters, and does not change during the lookup`() = runTest {
        routes.on(DISCOVER, 502, """{"error":"no"}""")
        val vm = screen()
        vm.choose(Provider.Other)
        vm.editEmail("\u200B L\u00E9a.Martin\u00A0@Exemple.CH\u2060\n")
        vm.next()
        vm.editEmail("autre@exemple.ch")
        vm.next()
        assertEquals("l\u00E9a.martin@exemple.ch", vm.step<SignInStep.Password>().form.email)
        assertEquals("l\u00E9a.martin@exemple.ch", vm.state.value.email)
        assertEquals("{\"email\":\"l\u00E9a.martin@exemple.ch\"}", routes.calls(DISCOVER).single().body.readUtf8())
    }

    @Test
    fun `capitals do not make a second login for sending`() {
        val server = Json { ignoreUnknownKeys = true }
            .decodeFromString<io.selfhostr.plimail.api.models.AutodiscoverResult>(found("").replace("\"smtpUsername\":null", "\"smtpUsername\":\"LEA\""))
        assertEquals("", server.toForm("lea@exemple.ch").smtpUser)
    }

    @Test
    fun `without a network the address stays, to try again`() = runTest {
        mock.server.shutdown()
        val vm = screen().type("lea@exemple.ch")
        assertEquals(AddressError.Network, vm.step<SignInStep.Address> { !it.busy }.error)
        assertEquals("lea@exemple.ch", vm.state.value.email)
    }

    @Test
    fun `nothing found leaves the servers to type`() = runTest {
        routes.on(DISCOVER, 502, """{"error":"no"}""")
        val step = screen().type("lea@exemple.ch").step<SignInStep.Password>()
        assertTrue(step.showServers)
        assertFalse(step.ready)
        assertEquals("lea@exemple.ch", step.form.user)
    }

    // What the server says is followed

    @Test
    fun `redirect goes to the web, never to a password`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"redirect","microsoftAccount":null""", oauth = "google"))
        assertEquals("${serverUrl.trimEnd('/')}/settings/accounts", screen().type("lea@gmail.com").step<SignInStep.OnWeb>().url)
    }

    @ParameterizedTest
    @CsvSource("personal,false", "work,true")
    fun `unavailable says so and offers another address`(kind: String, work: Boolean) = runTest {
        routes.on(DISCOVER, 200, outlook("unavailable", kind))
        val vm = screen().type("lea@entreprise.ch")
        assertEquals(work, vm.step<SignInStep.Unavailable>().work)
        assertTrue(routes.calls(START).isEmpty())
        vm.back()
        assertEquals("lea@entreprise.ch", vm.state.value.email)
        assertTrue(vm.state.value.step is SignInStep.Address)
    }

    @Test
    fun `an older server without signIn gives a password, but not to Microsoft`() = runTest {
        routes.on(DISCOVER, 200, found(""))
        routes.on(DISCOVER, 200, found("", oauth = "microsoft"))
        val vm = screen().type("lea@exemple.ch")
        assertFalse(vm.step<SignInStep.Password>().google)
        vm.back()
        vm.type("lea@outlook.com").step<SignInStep.OnWeb>()
    }

    @Test
    fun `a way this app does not know, or a password for Microsoft, goes to the web`() = runTest {
        routes.on(DISCOVER, 200, outlook("passkey"))
        routes.on(DISCOVER, 200, outlook("password"))
        val vm = screen().type("lea@outlook.com")
        vm.step<SignInStep.OnWeb>()
        vm.back()
        vm.type("lea@outlook.com").step<SignInStep.OnWeb>()
    }

    @ParameterizedTest
    @CsvSource("google", "none")
    fun `a way this app does not know is not an older server, whoever hosts the address`(oauth: String) = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"passkey","microsoftAccount":null""", oauth = oauth.takeIf { it != "none" }))
        screen().type("lea@exemple.ch").step<SignInStep.OnWeb>()
    }

    // Another session of Plimail

    @Test
    fun `signing out drops what is typed and what waits, and sends nothing with the next user's token`() = runTest {
        outlookServer(200 to PENDING)
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        val waiting = screen()
        waiting.front(false)
        waiting.type("lea@outlook.com").step<SignInStep.Code>()
        val typing = screen().type("lea@exemple.ch")
        typing.step<SignInStep.Password>()
        typing.edit { it.copy(password = "secret de lea") }
        val sent = routes.requests.size

        sessions.signedIn(StoredSession(serverUrl, "plmd_u", "d2", "max"))
        for (vm in listOf(waiting, typing)) {
            assertEquals(SignInFailure.SessionEnded, vm.step<SignInStep.Failed>().why)
            assertEquals("", vm.state.value.email)
            vm.submit()
            vm.front(true)
        }
        assertNotSecure()
        store.clear()
        delay(60_000)
        withContext(Dispatchers.Default) { delay(200) }
        assertEquals(sent, routes.requests.size)
    }

    @Test
    fun `a renewed token is the same session`() = runTest {
        outlookServer(200 to PENDING)
        val vm = screen()
        vm.front(false)
        vm.type("lea@outlook.com").step<SignInStep.Code>()
        assertTrue(sessions.tokenRefreshed(sessions.session!!, "plmd_v", null, 1L))
        delay(1_000)
        assertTrue(vm.state.value.step is SignInStep.Code)
    }

    @Test
    fun `what the system kept for another user is not taken up`() = runTest {
        val kept = SavedStateHandle(mapOf("owner" to "d0@$serverUrl", "email" to "max@outlook.com", "flow" to "f0", "flowEnd" to 900_000L))
        val vm = screen(handle = kept)
        assertEquals(AccountSignInUiState(), vm.state.value)
        delay(10_000)
        assertTrue(routes.requests.isEmpty())
    }

    // A password

    @ParameterizedTest
    @CsvSource(
        """'{"ok":false,"code":"a_new_one","error":"Refus"}'""",
        """'{"ok":false,"error":"Refus"}'""",
    )
    fun `a refusal with a code this app does not know adds nothing`(imap: String) = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":$imap,"smtp":null}""")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "secret") }
        assertFalse(vm.state.value.toString().contains("secret"))
        assertFalse(vm.step<SignInStep.Password>().form.toString().contains("secret"))
        vm.submit()
        val refused = vm.step<SignInStep.Password> { it.error != null }
        // A code this app does not know reads as `connection`; the server's English is never shown.
        assertEquals(SettingsError.ProbeConnection, refused.error)
        assertTrue(routes.calls("POST /api/accounts").isEmpty())
    }

    @Test
    fun `the window stays hidden through Home and goes when the secret screen is closed`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        assertTrue(appLock.secureNow())
        // Home and back: the screen is still open, the flag stays.
        vm.front(false)
        assertTrue(appLock.secureNow())
        vm.front(true)
        assertTrue(appLock.secureNow())
        // The screen is closed while the model lives on: nothing secret shows any more.
        vm.screenClosed()
        assertNotSecure()
        // Shown again (another entry into the screen): hidden again.
        vm.screenOpened()
        assertTrue(appLock.secureNow())
    }

    @Test
    fun `an answer after the model is gone never sets the flag again`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        assertTrue(appLock.secureNow())
        store.clear()
        assertNotSecure()
        vm.screenOpened()
        vm.editEmail("autre@exemple.ch")
        assertNotSecure()
    }

    @Test
    fun `the window is hidden before a secret step is published and shown again once a plain step replaced it`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":{"ok":true}}""")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("POST /api/accounts", 200, account("n", "lea@exemple.ch", ""))
        val vm = screen()
        // A collector sees the flag as it is when each step reaches it.
        val seen = mutableListOf<Pair<SignInStep, Boolean>>()
        val job = launch(Dispatchers.Unconfined) { vm.state.collect { seen += it.step to appLock.secureNow() } }
        vm.type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "secret") }
        vm.submit()
        vm.step<SignInStep.Done>()
        assertNotSecure()
        job.cancel()
        val secret = seen.filter { it.first is SignInStep.Password }
        assertTrue(secret.isNotEmpty())
        // Never drawn without the flag.
        assertTrue(secret.all { it.second })
    }

    @Test
    fun `Gmail takes an app password, typed with its spaces, tested then added`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null""", oauth = "google"))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":{"ok":true}}""")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("POST /api/accounts", 200, account("n", "lea@gmail.com", ""))
        val vm = screen().type("lea@gmail.com")
        assertTrue(vm.step<SignInStep.Password>().google)
        assertTrue(appLock.secureNow())
        vm.edit { it.copy(password = "abcd efgh ijkl mnop") }
        assertFalse(vm.state.value.toString().contains("abcd"))
        vm.submit()
        // A second tap while the first is on its way.
        vm.submit()
        assertEquals(SignInStep.Done("lea@gmail.com", repaired = false), vm.step<SignInStep.Done>())
        assertNotSecure()
        for (route in listOf("POST /api/accounts/test", "POST /api/accounts")) {
            val sent = Json.parseToJsonElement(routes.calls(route).single().body.readUtf8()).jsonObject
            assertEquals("abcdefghijklmnop", sent["auth_pass"]!!.jsonPrimitive.content)
            assertEquals("imap.gmail.com", sent["imap_host"]!!.jsonPrimitive.content)
            assertEquals("STARTTLS", sent["smtp_tls"]!!.jsonPrimitive.content)
        }
    }

    @ParameterizedTest
    @CsvSource(
        "auth_failed,ProbeAuthFailed",
        "connection,ProbeConnection",
        "ms_imap_disabled_personal,ProbeImapOffPersonal",
        "ms_imap_disabled_work,ProbeImapOffWork",
        "oauth_reauth,ProbeReauth",
        "oauth_app_config,ProbeAppConfig",
    )
    fun `every known code of a refused test is said in French, never in the server's English`(code: String, expected: String) = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":false,"code":"$code","error":"Invalid credentials"},"smtp":null}""")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "x") }
        vm.submit()
        val refused = vm.step<SignInStep.Password> { it.error != null }
        assertEquals(SettingsError.valueOf(expected), refused.error)
        assertEquals(refused.error, SettingsError.forProbe(code))
    }

    @Test
    fun `a password the server refuses adds nothing and can be typed again`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":false,"code":"auth_failed","error":"Mot de passe refusé"},"smtp":null}""")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.submit()
        assertTrue(routes.calls("POST /api/accounts/test").isEmpty())
        vm.edit { it.copy(password = "faux mot de passe") }
        vm.submit()
        val refused = vm.step<SignInStep.Password> { it.error != null }
        assertEquals(SettingsError.ProbeAuthFailed, refused.error)
        assertFalse(refused.busy)
        assertTrue(routes.calls("POST /api/accounts").isEmpty())
        // Not Google: the spaces are part of it.
        val sent = Json.parseToJsonElement(routes.calls("POST /api/accounts/test").single().body.readUtf8()).jsonObject
        assertEquals("faux mot de passe", sent["auth_pass"]!!.jsonPrimitive.content)
    }

    @Test
    fun `an answer lost while adding does not add the account twice`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":null}""")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/accounts", 200, "[${account("n", "Lea@Exemple.ch", "")}]")
        routes.lose("POST /api/accounts")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "secret") }
        vm.submit()
        assertEquals(SettingsError.Network, vm.step<SignInStep.Password> { it.error != null }.error)
        vm.submit()
        vm.step<SignInStep.Done>()
        assertEquals(1, routes.calls("POST /api/accounts").size)
    }

    @ParameterizedTest
    @CsvSource("500", "502", "504")
    fun `a 5xx while adding is an answer lost, the server is asked what became of the account`(status: Int) = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":null}""")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/accounts", 200, "[${account("n", "Lea@Exemple.ch", "")}]")
        routes.on("POST /api/accounts", status, """{"error":"Internal server error"}""")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "secret") }
        vm.submit()
        // Not there yet when asked at once: said, and looked for again before anything is added.
        assertEquals(SettingsError.AddUnknown, vm.step<SignInStep.Password> { it.error != null }.error)
        vm.submit()
        vm.step<SignInStep.Done>()
        assertEquals(1, routes.calls("POST /api/accounts").size)
    }

    @Test
    fun `an account added in spite of a 5xx is said to be there at once`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":null}""")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/accounts", 200, "[${account("n", "Lea@Exemple.ch", "")}]")
        routes.on("POST /api/accounts", 502, "<html>Bad gateway</html>")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "secret") }
        vm.submit()
        vm.step<SignInStep.Done>()
        assertEquals(1, routes.calls("POST /api/accounts").size)
    }

    @Test
    fun `an account that is already there is not added again`() = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":null}""")
        routes.on("GET /api/accounts", 200, "[${account("n", "Lea@Exemple.ch", "")}]")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "secret") }
        vm.submit()
        assertEquals(SettingsError.AlreadyThere, vm.step<SignInStep.Password> { it.error != null }.error)
        assertTrue(routes.calls("POST /api/accounts").isEmpty())
    }

    @ParameterizedTest
    @CsvSource("401,SessionEnded", "423,Locked", "429,TooMany")
    fun `the server's English refusals are said in the app's words`(status: Int, error: SettingsError) = runTest {
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null"""))
        routes.on("POST /api/accounts/test", status, """{"error":"Too many requests"}""")
        val vm = screen().type("lea@exemple.ch")
        vm.step<SignInStep.Password>()
        vm.edit { it.copy(password = "secret") }
        vm.submit()
        val step = vm.step<SignInStep.Password> { it.error != null }
        assertEquals(error, step.error)
    }

    // A code

    @Test
    fun `the code shows, the wait goes on by itself and the mailbox opens`() = runTest {
        outlookServer(200 to PENDING, 200 to """{"status":"pending","retryAfter":10}""", 200 to DONE)
        val vm = screen()
        vm.front(false)
        vm.type("autre@outlook.com")
        val step = vm.step<SignInStep.Code>()
        assertEquals(USER_CODE, step.userCode)
        assertEquals("https://www.microsoft.com/link", step.page)
        assertTrue(appLock.secureNow())
        assertFalse(vm.state.value.toString().contains(USER_CODE))
        vm.front(true)
        // The address that signed in, not the one typed.
        assertEquals(SignInStep.Done("lea@outlook.com", repaired = false), vm.step<SignInStep.Done>())
        assertEquals(3, routes.calls(CHECK).size)
        assertEquals("""{}""", routes.calls(START).single().body.readUtf8())
        assertEquals("1", routes.calls(RECONNECT).single().requestUrl!!.queryParameter("wait"))
        assertNotSecure()
        store.clear()
        assertTrue(routes.calls(CANCEL).isEmpty())
    }

    @Test
    fun `nothing is asked while the browser is in front, and at once on the way back`() = runTest {
        outlookServer(200 to PENDING)
        val vm = screen()
        vm.front(false)
        vm.type("lea@outlook.com").step<SignInStep.Code>()
        delay(600_000)
        assertTrue(routes.calls(CHECK).isEmpty())
        val before = testScheduler.currentTime
        vm.front(true)
        called(CHECK)
        assertTrue(testScheduler.currentTime >= before)
        vm.front(false)
    }

    @ParameterizedTest
    @CsvSource(
        "expired,Expired,NewCode", "denied,Denied,Restart", "locked,Locked,Restart", "provider,Provider,Restart",
        "exchange,Exchange,Restart", "identity,Identity,Restart", "no_refresh_token,NoRefreshToken,Restart",
        "scope,Scope,Restart", "account_not_found,AccountNotFound,Close", "exists,Exists,Close", "limit,Limit,Restart",
        "failed,Failed,Restart", "a_new_one,Failed,Restart",
    )
    fun `each refusal has its sentence and its button`(error: String, why: SignInFailure, action: FailureAction) = runTest {
        outlookServer(200 to """{"status":"failed","error":"$error"}""")
        val step = screen().type("lea@outlook.com").step<SignInStep.Failed>()
        assertEquals(why, step.why)
        assertEquals(action, step.why.action)
        assertNotSecure()
    }

    @Test
    fun `another account names both addresses`() = runTest {
        outlookServer(200 to """{"status":"failed","error":"wrong_account","signedInAs":"a@live.com","expected":"b@live.com"}""")
        assertEquals(
            SignInStep.Failed(SignInFailure.WrongAccount, "a@live.com", "b@live.com"),
            screen().type("b@live.com").step<SignInStep.Failed>(),
        )
    }

    @Test
    fun `a sign-in the server no longer knows is an expired code, and a new one starts`() = runTest {
        outlookServer(404 to """{"error":"Not found"}""", 200 to DONE)
        val vm = screen().type("lea@outlook.com")
        assertEquals(SignInFailure.Expired, vm.step<SignInStep.Failed>().why)
        vm.restart()
        vm.step<SignInStep.Done>()
        assertEquals(2, routes.calls(START).size)
        assertEquals(1, routes.calls(DISCOVER).size)
    }

    @Test
    fun `an ended session is not a lost network`() = runTest {
        outlookServer(401 to """{"error":"Not authenticated"}""")
        assertEquals(SignInFailure.SessionEnded, screen().type("lea@outlook.com").step<SignInStep.Failed>().why)
        assertEquals(1, routes.calls(CHECK).size)
    }

    @Test
    fun `leaving with a check under way tells the lists of accounts to read again`() = runTest {
        outlookServer(200 to PENDING)
        val told = async(Dispatchers.Default) { withTimeout(5_000) { changed.events.first() } }
        withContext(Dispatchers.Default) { delay(100) }
        val vm = screen()
        vm.front(false)
        vm.type("lea@outlook.com").step<SignInStep.Code>()
        store.clear()
        told.await()
        assertEquals(1, routes.calls(CANCEL).size)
    }

    @Test
    fun `a locked session ends it`() = runTest {
        outlookServer(423 to """{"error":"Locked","locked":true}""")
        assertEquals(SignInFailure.Locked, screen().type("lea@outlook.com").step<SignInStep.Failed>().why)
        called(CANCEL)
    }

    @Test
    fun `a code nobody types ends by itself, and is cancelled`() = runTest {
        outlookServer(200 to """{"status":"pending","retryAfter":60}""")
        val vm = screen().type("lea@outlook.com")
        assertEquals(SignInFailure.Expired, vm.step<SignInStep.Failed>().why)
        assertTrue(routes.calls(CHECK).size in 15..17) { "${routes.calls(CHECK).size} checks in 15 minutes" }
        called(CANCEL)
    }

    @Test
    fun `a server in trouble is asked again, and the sign-in ends well`() = runTest {
        outlookServer(503 to "{}", 429 to "{}", 200 to DONE)
        screen().type("lea@outlook.com").step<SignInStep.Done>()
        assertEquals(3, routes.calls(CHECK).size)
    }

    @ParameterizedTest
    @CsvSource(
        "409,not_configured,NotConfigured,Close", "404,account_not_found,AccountNotFound,Close", "429,limit,Limit,Restart",
        "429,,Limit,Restart", "502,provider,Provider,Restart", "423,,Locked,Restart", "500,,Provider,Restart",
        "401,,SessionEnded,Close", "404,,NotConfigured,Close",
    )
    fun `no code given says why`(status: Int, code: String?, why: SignInFailure, action: FailureAction) = runTest {
        routes.on(DISCOVER, 200, outlook())
        routes.on(START, status, if (code == null) """{"error":"no"}""" else """{"error":"no","code":"$code"}""")
        val step = screen().type("lea@outlook.com").step<SignInStep.Failed>()
        assertEquals(why, step.why)
        assertEquals(action, step.why.action)
    }

    @Test
    fun `a page that is not Microsoft's is never shown, and the sign-in is cancelled`() = runTest {
        routes.on(DISCOVER, 200, outlook())
        routes.on(START, 200, code(page = "https://microsoft.com@evil.example/link"))
        routes.on(CANCEL, 200, """{"ok":true}""")
        assertEquals(SignInFailure.Page, screen().type("lea@outlook.com").step<SignInStep.Failed>().why)
        called(CANCEL)
        assertTrue(routes.calls(CHECK).isEmpty())
    }

    @Test
    fun `leaving the screen, or changing the address, cancels`() = runTest {
        outlookServer(200 to PENDING)
        val handle = SavedStateHandle()
        val vm = screen(handle = handle)
        vm.front(false)
        vm.type("lea@outlook.com").step<SignInStep.Code>()
        assertEquals("f1", handle.get<String>("flow"))
        vm.back()
        called(CANCEL, 1)
        assertNull(handle.get<String>("flow"))
        vm.type("lea@outlook.com").step<SignInStep.Code>()
        store.clear()
        called(CANCEL, 2)
        assertNotSecure()
    }

    @Test
    fun `after the process died the sign-in goes on, and the code was not kept`() = runTest {
        outlookServer(200 to DONE)
        val handle = SavedStateHandle()
        val first = screen(handle = handle)
        first.front(false)
        first.type("lea@outlook.com").step<SignInStep.Code>()
        val saved = handle.keys().associateWith { handle.get<Any?>(it) }
        assertEquals(setOf("owner", "email", "byAddress", "flow", "flowEnd"), saved.keys)
        assertFalse(saved.toString().contains(USER_CODE))

        val second = screen(handle = SavedStateHandle(saved))
        assertEquals("lea@outlook.com", second.state.value.email)
        second.step<SignInStep.Done>()
        assertEquals(1, routes.calls(START).size)
        assertEquals(1, routes.calls(CHECK).size)
    }

    // IMAP off at Outlook.com

    @Test
    fun `IMAP off is explained, and trying again needs no new code`() = runTest {
        outlookServer(200 to DONE)
        routes.reset(RECONNECT)
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"failed","code":"ms_imap_disabled_personal","error":"x"}""")
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"connected"}""")
        val handle = SavedStateHandle()
        val vm = screen(handle = handle).type("lea@outlook.com")
        vm.step<SignInStep.ImapOff>()
        // The browser took over and the process died: still there.
        val again = screen(handle = SavedStateHandle(handle.keys().associateWith { handle.get<Any?>(it) }))
        assertEquals(SignInStep.ImapOff("acc"), again.state.value.step)
        vm.retryConnection()
        vm.step<SignInStep.Done>()
        assertEquals(1, routes.calls(START).size)
    }

    @Test
    fun `a first connection still going on is left to go on`() = runTest {
        outlookServer(200 to DONE)
        routes.reset(RECONNECT)
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"connecting"}""")
        screen().type("lea@outlook.com").step<SignInStep.Done>()
    }

    @Test
    fun `a first connection that failed, or whose answer is lost, is not said to be connected`() = runTest {
        outlookServer(200 to DONE)
        routes.reset(RECONNECT)
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"failed","code":"connection","error":"x"}""")
        val vm = screen().type("lea@outlook.com")
        assertEquals(SettingsError.SignInRefused, vm.step<SignInStep.NotOpened>().error)
        routes.reset(RECONNECT)
        routes.lose(RECONNECT)
        vm.retryConnection()
        vm.step<SignInStep.NotOpened> { it.error == SettingsError.Network }
        routes.reset(RECONNECT)
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"connected"}""")
        vm.retryConnection()
        vm.step<SignInStep.Done>()
    }

    @ParameterizedTest
    @CsvSource("429,TooMany", "423,Locked", "401,SessionEnded", "0,Network")
    fun `after IMAP off, a retry without the server's word is not a connection`(status: Int, error: SettingsError) = runTest {
        outlookServer(200 to DONE)
        routes.reset(RECONNECT)
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"failed","code":"ms_imap_disabled_personal","error":"x"}""")
        val vm = screen().type("lea@outlook.com")
        vm.step<SignInStep.ImapOff>()
        routes.reset(RECONNECT)
        if (status == 0) routes.lose(RECONNECT) else routes.on(RECONNECT, status, """{"error":"no"}""")
        vm.retryConnection()
        assertEquals(error, vm.step<SignInStep.ImapOff> { it.error != null }.error)
        routes.reset(RECONNECT)
        routes.on(RECONNECT, 200, """{"ok":true,"connection":"connected"}""")
        vm.retryConnection()
        vm.step<SignInStep.Done>()
    }

    // Signing in again

    @ParameterizedTest
    @CsvSource("502", "200")
    fun `a Microsoft account whose domain nothing knows is signed in again with a code`(status: Int) = runTest {
        outlookServer(200 to """{"status":"failed","error":"wrong_account","signedInAs":"a@live.com","expected":"lea@exemple.ch"}""")
        routes.reset(DISCOVER)
        routes.on(DISCOVER, status, if (status == 200) found(""","signIn":"password","microsoftAccount":null""") else """{"error":"no"}""")
        routes.on("GET /api/accounts", 200, "[${account("acc", "lea@exemple.ch", ""","oauth_provider":"microsoft"""")}]")
        assertEquals(SignInFailure.WrongAccount, screen("acc").step<SignInStep.Failed>().why)
        assertEquals("""{"accountId":"acc"}""", routes.calls(START).single().body.readUtf8())
    }

    @Test
    fun `a Microsoft account is signed in again with a code, for that account`() = runTest {
        outlookServer(200 to DONE)
        routes.on("GET /api/accounts", 200, "[${account("acc", "lea@outlook.com", ""","oauth_provider":"microsoft","sync_error_code":"oauth_reauth"""")}]")
        val vm = screen("acc")
        assertEquals(SignInStep.Done("lea@outlook.com", repaired = true), vm.step<SignInStep.Done>())
        assertEquals("""{"accountId":"acc"}""", routes.calls(START).single().body.readUtf8())
    }

    @Test
    fun `an account whose IMAP is off starts there, without a code`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("acc", "lea@outlook.com", ""","oauth_provider":"microsoft","sync_error_code":"ms_imap_disabled_personal"""")}]")
        screen("acc").step<SignInStep.ImapOff>()
        assertTrue(routes.calls(DISCOVER).isEmpty())
    }

    @Test
    fun `a Microsoft account kept with a password is not asked for one`() = runTest {
        outlookServer()
        routes.on("GET /api/accounts", 200, "[${account("acc", "lea@outlook.com", ""","sync_error_code":"auth_failed"""")}]")
        assertEquals(SignInFailure.Exists, screen("acc").step<SignInStep.Failed>().why)
        assertTrue(routes.calls(START).isEmpty())
    }

    @Test
    fun `a Gmail account gets a new app password, on its own servers`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("g", "lea@gmail.com", ""","sync_error_code":"auth_failed"""")}]")
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null""", oauth = "google"))
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":null}""")
        routes.on("PUT /api/accounts/g", 200, account("g", "lea@gmail.com", ""))
        val vm = screen("g")
        assertTrue(vm.step<SignInStep.Password>().google)
        vm.edit { it.copy(password = "abcd efgh ijkl mnop") }
        vm.submit()
        assertTrue(vm.step<SignInStep.Done>().repaired)
        val sent = Json.parseToJsonElement(routes.calls("PUT /api/accounts/g").single().body.readUtf8()).jsonObject
        assertEquals("abcdefghijklmnop", sent["auth_pass"]!!.jsonPrimitive.content)
        assertEquals("imap.gmail.com", sent["imap_host"]!!.jsonPrimitive.content)
    }

    @Test
    fun `an account signed in by Google goes to the web`() = runTest {
        routes.on("GET /api/accounts", 200, "[${account("g", "lea@gmail.com", ""","oauth_provider":"google"""")}]")
        routes.on(DISCOVER, 200, found(""","signIn":"password","microsoftAccount":null""", oauth = "google"))
        screen("g").step<SignInStep.OnWeb>()
    }

    @Test
    fun `an account that is gone, or a list that does not load, says so`() = runTest {
        routes.on("GET /api/accounts", 500, """{"error":"x"}""")
        routes.on("GET /api/accounts", 200, "[]")
        val vm = screen("acc")
        assertEquals(SettingsError.Load, vm.step<SignInStep.Loading> { it.error != null }.error)
        vm.load()
        vm.step<SignInStep.Loading> { it.error == SettingsError.NotFound }
    }
}
