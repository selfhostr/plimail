package io.selfhostr.plimail.feature.settings

import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

/** Réglages > Adresse de secours against a mock server: every answer of the two routes, and an older server. */
class RecoveryAddressTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val get = "GET /api/auth/profile/recovery-email"
    private val patch = "PATCH /api/auth/profile/recovery-email"

    @AfterEach
    fun close() = mock.close()

    private fun page(): RecoveryAddressViewModel = RecoveryAddressViewModel(mock.api<AuthApi>(), mock.api<AccountsApi>())

    private fun account(id: String, aliases: String = "") = """
        {"id":"$id","name":"Compte $id","email_address":"$id@exemple.ch","color":"#7da9ff","protocol":"imap",
         "imap_skip_tls_verify":false,"oauth_public_client":false,"include_in_unified_inbox":true,
         "notifications_muted":false,"notificationFolders":["INBOX"],"folder_mappings":{},"signature_enabled":true,
         "signature":null,"signature_id":null,
         "categorization_enabled":false,"auto_cc_addresses":[],"auto_bcc_addresses":[],"aliases":[$aliases]}
    """.trimIndent()

    private fun noAccounts() = routes.on("GET /api/accounts", 200, "[]")

    @Test
    fun `an older server that has no pending address reads as none`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":"Ancienne@Exemple.org"}""")
        val s = page().state.until { it.loaded }
        assertEquals("ancienne@exemple.org", s.email)
        assertNull(s.pending)
    }

    @Test
    fun `a new address needs the password, is sent lower case, and then waits for its link`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":null,"pendingEmail":null}""")
        routes.on(patch, 200, """{"ok":true}""")
        val vm = page()
        vm.state.until { it.loaded }
        vm.open(RecoveryForm.Add)
        vm.address(" Moi@Exemple.org ")
        assertFalse(vm.state.value.canSend)
        vm.password("secret")
        assertTrue(vm.state.value.canSend)
        routes.reset(get)
        routes.on(get, 200, """{"email":null,"pendingEmail":"moi@exemple.org"}""")
        vm.submit()
        val s = vm.state.until { it.done != null && it.pending != null }
        assertEquals(RecoveryDone.Sent("moi@exemple.org"), s.done)
        assertEquals("moi@exemple.org", s.pending)
        assertNull(s.email)
        assertNull(s.form)
        assertEquals("""{"email":"moi@exemple.org","currentPassword":"secret"}""", routes.calls(patch).single().body.readUtf8())
    }

    @Test
    fun `an older server sets the address at once and the page says it is saved, not that a link went out`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":null}""")
        routes.on(patch, 200, """{"ok":true}""")
        val vm = page()
        vm.state.until { it.loaded }
        vm.open(RecoveryForm.Add)
        vm.address("moi@exemple.org")
        vm.password("secret")
        routes.reset(get)
        routes.on(get, 200, """{"email":"moi@exemple.org"}""")
        vm.submit()
        val s = vm.state.until { it.done is RecoveryDone.Saved }
        assertEquals("moi@exemple.org", s.email)
        assertNull(s.pending)
    }

    @Test
    fun `the address already in force cannot be sent again, and a mailbox of this Plimail is only a warning`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":"secours@exemple.org","pendingEmail":null}""")
        val vm = page()
        vm.state.until { it.loaded }
        vm.open(RecoveryForm.Change)
        vm.address("Secours@exemple.org")
        vm.password("x")
        assertTrue(vm.state.value.sameAsCurrent)
        assertFalse(vm.state.value.canSend)
        vm.address("pas une adresse")
        assertFalse(vm.state.value.canSend)
        assertTrue(routes.calls(patch).isEmpty())
    }

    @Test
    fun `the mailboxes and aliases of the person are read, and an address among them warns without refusing`() = runTest {
        val alias = """{"id":"al1","account_id":"a","name":"","email":"Alias@exemple.ch","reply_to":null,"signature":null,"signature_id":null,"created_at":"2026-01-01T10:00:00Z"}"""
        routes.on("GET /api/accounts", 200, "[${account("a", alias)}]")
        routes.on(get, 200, """{"email":null,"pendingEmail":null}""")
        val vm = page()
        val s = vm.state.until { it.loaded && it.ownAddresses.isNotEmpty() }
        assertEquals(setOf("a@exemple.ch", "alias@exemple.ch"), s.ownAddresses)
        vm.open(RecoveryForm.Add)
        vm.address("Alias@Exemple.ch")
        vm.password("x")
        assertTrue(vm.state.value.ownMailbox)
        assertTrue(vm.state.value.canSend)
        vm.address("ailleurs@exemple.org")
        assertFalse(vm.state.value.ownMailbox)
    }

    @Test
    fun `cancelling a pending address saves the one in force again, without a password`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":"ancienne@exemple.org","pendingEmail":"nouvelle@exemple.org"}""")
        routes.on(patch, 200, """{"ok":true}""")
        val vm = page()
        vm.state.until { it.loaded }
        routes.reset(get)
        routes.on(get, 200, """{"email":"ancienne@exemple.org","pendingEmail":null}""")
        vm.cancelPending()
        val s = vm.state.until { it.done == RecoveryDone.Cancelled && it.pending == null }
        assertEquals("ancienne@exemple.org", s.email)
        assertEquals("""{"email":"ancienne@exemple.org"}""", routes.calls(patch).single().body.readUtf8())
    }

    @Test
    fun `cancelling with no address in force saves null`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":null,"pendingEmail":"nouvelle@exemple.org"}""")
        routes.on(patch, 200, """{"ok":true}""")
        val vm = page()
        vm.state.until { it.loaded }
        vm.cancelPending()
        vm.state.until { it.done == RecoveryDone.Cancelled }
        assertEquals("""{"email":null}""", routes.calls(patch).single().body.readUtf8())
    }

    @Test
    fun `sending the link again asks for the password and starts from the pending address`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":"ancienne@exemple.org","pendingEmail":"nouvelle@exemple.org"}""")
        routes.on(patch, 200, """{"ok":true}""")
        val vm = page()
        vm.state.until { it.loaded }
        vm.open(RecoveryForm.Resend)
        assertEquals("nouvelle@exemple.org", vm.state.value.address)
        assertFalse(vm.state.value.canSend)
        vm.password("secret")
        vm.submit()
        assertEquals(RecoveryDone.Sent("nouvelle@exemple.org"), vm.state.until { it.done != null }.done)
    }

    @Test
    fun `removing needs the password and says so`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":"ancienne@exemple.org","pendingEmail":null}""")
        routes.on(patch, 200, """{"ok":true}""")
        val vm = page()
        vm.state.until { it.loaded }
        vm.open(RecoveryForm.Remove)
        assertFalse(vm.state.value.canSend)
        vm.password("secret")
        routes.reset(get)
        routes.on(get, 200, """{"email":null,"pendingEmail":null}""")
        vm.submit()
        val s = vm.state.until { it.done == RecoveryDone.Removed && it.email == null }
        assertNull(s.pending)
        assertEquals("""{"email":null,"currentPassword":"secret"}""", routes.calls(patch).single().body.readUtf8())
    }

    @Test
    fun `each answer of the server has its calm sentence, and the form stays open`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":null,"pendingEmail":null}""")
        val cases = listOf(
            Triple(403, """{"error":"The current password is wrong","code":"wrong_password"}""", RecoveryError.WrongPassword),
            Triple(403, """{"error":"Enter your current password to change the recovery email.","code":"reauth_required"}""", RecoveryError.ReauthRequired),
            Triple(400, """{"error":"This account signs in without a password","code":"no_password"}""", RecoveryError.NoPassword),
            Triple(429, """{"error":"Too many attempts. Try again later.","code":"rate_limited"}""", RecoveryError.RateLimited),
            Triple(429, """{"error":"Too many recovery email changes. Try again later."}""", RecoveryError.TooManyLinks),
            Triple(400, """{"error":"Invalid email address"}""", RecoveryError.Invalid),
            Triple(409, """{"error":"This recovery email is already used by another account."}""", RecoveryError.Taken),
            Triple(503, """{"error":"Email sending is disabled","code":"smtp_disabled"}""", RecoveryError.SmtpDisabled),
            Triple(500, """{"error":"The confirmation email could not be sent."}""", RecoveryError.SendFailed),
            Triple(401, """{"error":"Not authenticated"}""", RecoveryError.SessionEnded),
            Triple(423, """{"error":"Locked","locked":true}""", RecoveryError.Locked),
            Triple(418, "{}", RecoveryError.Other),
        )
        val vm = page()
        vm.state.until { it.loaded }
        vm.open(RecoveryForm.Add)
        vm.address("moi@exemple.org")
        vm.password("x")
        for ((status, body, expected) in cases) {
            routes.reset(patch)
            routes.on(patch, status, body)
            vm.submit()
            val s = vm.state.until { !it.busy && it.error != null }
            assertEquals(expected, s.error, "status $status")
            assertEquals(RecoveryForm.Add, s.form)
            assertNull(s.done)
            vm.password("x")
        }
    }

    @Test
    fun `a server that does not answer says so and keeps the form`() = runTest {
        noAccounts()
        routes.on(get, 200, """{"email":null,"pendingEmail":null}""")
        routes.lose(patch)
        val vm = page()
        vm.state.until { it.loaded }
        vm.open(RecoveryForm.Add)
        vm.address("moi@exemple.org")
        vm.password("x")
        vm.submit()
        assertEquals(RecoveryError.Network, vm.state.until { !it.busy && it.error != null }.error)
    }

    @Test
    fun `a read that fails says so and can be tried again`() = runTest {
        noAccounts()
        routes.on(get, 500, """{"error":"boom"}""")
        val vm = page()
        assertEquals(SettingsError.Load, vm.state.until { it.loadError != null }.loadError)
        routes.reset(get)
        routes.on(get, 200, """{"email":"a@exemple.org","pendingEmail":null}""")
        vm.load()
        assertEquals("a@exemple.org", vm.state.until { it.loaded }.email)
    }
}
