package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.MailSendApi
import io.selfhostr.plimail.api.endpoints.SignaturesApi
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

private const val IMG = "0123456789abcdef0123456789abcdef"
private const val IMG_ID = "01234567-89ab-cdef-0123-456789abcdef"

private fun sig(id: String, name: String, html: String) =
    """{"id":"$id","name":"$name","html":${Json.encodeToString(kotlinx.serialization.serializer<String>(), html)},"created_at":"2026-01-01T10:00:00Z","updated_at":"2026-01-01T10:00:00Z"}"""

private fun account(id: String, signatureId: String?, aliases: String = "") = """
    {"id":"$id","name":"Compte $id","email_address":"$id@exemple.ch","color":"#7da9ff","protocol":"imap",
     "imap_skip_tls_verify":false,"oauth_public_client":false,"include_in_unified_inbox":true,
     "notifications_muted":false,"notificationFolders":["INBOX"],"folder_mappings":{},"signature_enabled":true,
     "signature":null,"signature_id":${signatureId?.let { "\"$it\"" } ?: "null"},
     "categorization_enabled":false,"auto_cc_addresses":[],"auto_bcc_addresses":[],"aliases":[$aliases]}
""".trimIndent()

class SignaturesPgpTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)

    @AfterEach
    fun close() = mock.close()

    private fun list() = SignaturesViewModel(mock.api<SignaturesApi>(), mock.api<AccountsApi>())
    private fun edit(id: String?) = SignatureEditViewModel(SavedStateHandle(if (id == null) emptyMap() else mapOf("id" to id)), mock.api<SignaturesApi>(), mock.api<MailSendApi>())

    @Test
    fun `each account and alias shows its signature and assigning sends signatures_assign`() = runTest {
        routes.on("GET /api/signatures", 200, "[${sig("s1", "Travail", "<div>Noé</div>")}]")
        routes.on("GET /api/accounts", 200, "[${account("a", "s1", """{"id":"al1","account_id":"a","name":"","email":"alias@exemple.ch","reply_to":null,"signature":null,"signature_id":null,"created_at":"2026-01-01T10:00:00Z"}""")},${account("b", null)}]")
        routes.on("PUT /api/signatures/assignment", 200, """{"accountId":"b","aliasId":null,"signatureId":"s1","signature":"<div>Noé</div>"}""")
        val vm = list()
        vm.load()
        val s = vm.state.until { !it.loading && it.targets.isNotEmpty() }
        assertEquals(listOf("a" to null, "a" to "al1", "b" to null), s.targets.map { it.accountId to it.aliasId })
        assertEquals("s1", s.targets[0].signatureId)
        assertNull(s.targets[1].signatureId)
        vm.assign(s.targets[2], "s1")
        val after = vm.state.until { !it.assigning && it.targets[2].signatureId == "s1" }
        val body = Json.parseToJsonElement(routes.calls("PUT /api/signatures/assignment").single().body.readUtf8()).jsonObject
        assertEquals("b", body["accountId"]!!.jsonPrimitive.content)
        assertEquals("s1", body["signatureId"]!!.jsonPrimitive.content)
        assertNull(after.error)
    }

    @Test
    fun `choosing none sends no signature id`() = runTest {
        routes.on("GET /api/signatures", 200, "[${sig("s1", "Travail", "")}]")
        routes.on("GET /api/accounts", 200, "[${account("a", "s1")}]")
        routes.on("PUT /api/signatures/assignment", 200, """{"accountId":"a","aliasId":null,"signatureId":null,"signature":null}""")
        val vm = list()
        vm.load()
        val s = vm.state.until { it.targets.isNotEmpty() }
        vm.assign(s.targets.single(), null)
        vm.state.until { !it.assigning && it.targets.single().signatureId == null }
        val raw = routes.calls("PUT /api/signatures/assignment").single().body.readUtf8()
        // Absent and null both mean none (specs/api/signatures.md#signaturesassign).
        val sent = Json.parseToJsonElement(raw).jsonObject["signatureId"]
        assertTrue(sent == null || sent.toString() == "null", raw)
    }

    @Test
    fun `a failed assignment leaves the choice as it was and says so`() = runTest {
        routes.on("GET /api/signatures", 200, "[${sig("s1", "Travail", "")}]")
        routes.on("GET /api/accounts", 200, "[${account("a", null)}]")
        routes.on("PUT /api/signatures/assignment", 404, """{"error":"Signature not found"}""")
        val vm = list()
        vm.load()
        val s = vm.state.until { it.targets.isNotEmpty() }
        vm.assign(s.targets.single(), "s1")
        val after = vm.state.until { !it.assigning && it.error != null }
        assertNull(after.targets.single().signatureId)
    }

    @Test
    fun `a formatted signature is previewed with its images inlined, and editing as text drops them`() = runTest {
        routes.on("GET /api/signatures", 200, "[${sig("s1", "Pro", "<div><b>Noé</b></div><img src=\"/api/signature-images/$IMG_ID\">")}]")
        routes.on("GET /api/signature-images/$IMG_ID", 200, "PNGBYTES")
        val vm = edit("s1")
        val s = vm.state.until { it.previewHtml?.contains("data:image/") == true }
        assertFalse(s.editable)
        assertFalse(s.previewHtml!!.contains("/api/signature-images/"))
        vm.askEditAsText()
        assertTrue(vm.state.value.confirmText)
        // Cancelled: still read-only.
        vm.cancelEditAsText()
        assertFalse(vm.state.value.editable)
        vm.askEditAsText()
        vm.confirmEditAsText()
        assertTrue(vm.state.value.editable)
        assertNull(vm.state.value.previewHtml)

        routes.on("PUT /api/signatures/s1", 200, sig("s1", "Pro", "<div>Noé</div>"))
        vm.save()
        vm.state.until { it.done }
        val body = Json.parseToJsonElement(routes.calls("PUT /api/signatures/s1").single().body.readUtf8()).jsonObject
        assertEquals("<div>Noé</div>", body["html"]!!.jsonPrimitive.content)
    }

    private val own = """{"keys":[{"id":"k1","accountId":"a","fingerprint":"3a1f90c2aabbccdd11223344556677889900eeff","emails":["noe@exemple.ch"],"userIds":[],"algorithm":22,"keyCreatedAt":null,"createdAt":"2026-01-01T10:00:00Z","armoredPublic":"x","armoredPrivate":"y","protection":"passphrase","auto":true,"stale":false}]}"""
    private val ring = """{"keys":[{"id":"r1","email":"zoe@autre.ch","fingerprint":"AAAA1111BBBB2222CCCC3333DDDD4444EEEE5555","armored":"x","source":"wkd","verified":false,"firstSeen":"2026-01-01T10:00:00Z","lastSeen":"2026-01-01T10:00:00Z","auto":true}]}"""

    private fun pgp() = PgpViewModel(mock.api<PgpApi>(), mock.api<AccountsApi>())

    @Test
    fun `keys show their linked account and a grouped fingerprint`() = runTest {
        routes.on("GET /api/pgp/keys", 200, own)
        routes.on("GET /api/pgp/keyring", 200, ring)
        routes.on("GET /api/accounts", 200, "[${account("a", null)}]")
        val s = pgp().state.until { !it.loading }
        assertEquals("Compte a", s.own.single().accountName)
        assertTrue(s.own.single().auto)
        assertEquals("zoe@autre.ch", s.keyring.single().email)
        assertEquals("3A1F 90C2 AABB CCDD 1122 3344 5566 7788 9900 EEFF", groupFingerprint(s.own.single().fingerprint))
    }

    @Test
    fun `a server without the routes is an empty list, not an error`() = runTest {
        routes.on("GET /api/pgp/keys", 404, """{"error":"Not found"}""")
        routes.on("GET /api/pgp/keyring", 404, """{"error":"Not found"}""")
        routes.on("GET /api/accounts", 200, "[]")
        val s = pgp().state.until { !it.loading }
        assertTrue(s.own.isEmpty() && s.keyring.isEmpty())
        assertNull(s.error)
    }

    @Test
    fun `link, verify and remove call the key routes then reload`() = runTest {
        routes.on("GET /api/pgp/keys", 200, own)
        routes.on("GET /api/pgp/keyring", 200, ring)
        routes.on("GET /api/accounts", 200, "[${account("a", null)}]")
        routes.on("PATCH /api/pgp/keys/k1", 200, """{"ok":true}""")
        routes.on("PATCH /api/pgp/keyring/AAAA1111BBBB2222CCCC3333DDDD4444EEEE5555", 200, """{"ok":true}""")
        routes.on("DELETE /api/pgp/keys/k1", 200, """{"ok":true}""")
        val vm = pgp()
        vm.state.until { !it.loading }
        vm.link("k1", null)
        vm.state.until { !it.busy && routes.calls("GET /api/pgp/keys").size == 2 }
        val link = Json.parseToJsonElement(routes.calls("PATCH /api/pgp/keys/k1").single().body.readUtf8()).jsonObject
        assertTrue(link.containsKey("accountId"))
        assertEquals("null", link["accountId"].toString())
        vm.setVerified("AAAA1111BBBB2222CCCC3333DDDD4444EEEE5555", true)
        vm.state.until { !it.busy && routes.calls("GET /api/pgp/keyring").size == 3 }
        val ok = Json.parseToJsonElement(routes.calls("PATCH /api/pgp/keyring/AAAA1111BBBB2222CCCC3333DDDD4444EEEE5555").single().body.readUtf8()).jsonObject
        assertEquals("true", ok["verified"].toString())
        vm.removeOwn("k1")
        vm.state.until { !it.busy && routes.calls("DELETE /api/pgp/keys/k1").size == 1 && routes.calls("GET /api/pgp/keys").size == 4 }
    }

    @Test
    fun `a refused removal keeps the list and shows the error`() = runTest {
        routes.on("GET /api/pgp/keys", 200, own)
        routes.on("GET /api/pgp/keyring", 200, """{"keys":[]}""")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("DELETE /api/pgp/keys/k1", 500, """{"error":"boom"}""")
        val vm = pgp()
        vm.state.until { !it.loading }
        vm.removeOwn("k1")
        val s = vm.state.until { !it.busy && it.error != null }
        assertEquals(1, s.own.size)
        assertEquals(SettingsError.Save, s.error)
    }

    @Test
    fun `a key reads what protects it`() = runTest {
        routes.on("GET /api/pgp/keys", 200, own.replace("\"passphrase\"", "\"login\""))
        routes.on("GET /api/pgp/keyring", 200, ring)
        routes.on("GET /api/accounts", 200, "[]")
        assertEquals("login", pgp().state.until { !it.loading }.own.single().protection)
    }

    @Test
    fun `a pasted private key or a text that is no key is refused on the phone and never sent`() {
        assertNull(pgpImportProblem(""))
        assertEquals(R.string.settings_pgp_import_private, pgpImportProblem("-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc"))
        assertEquals(R.string.settings_pgp_import_not_key, pgpImportProblem("bonjour"))
        assertNull(pgpImportProblem("-----BEGIN PGP PUBLIC KEY BLOCK-----\nabc\n-----END PGP PUBLIC KEY BLOCK-----"))
        assertFalse(PgpImport(text = "x", problem = R.string.settings_pgp_import_not_key).ready)
    }

    @Test
    fun `importing a public key posts it to the keyring, closes the page and reloads`() = runTest {
        routes.on("GET /api/pgp/keys", 200, """{"keys":[]}""")
        routes.on("GET /api/pgp/keyring", 200, ring)
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("POST /api/pgp/keyring", 201, """{"added":[]}""")
        val vm = pgp()
        vm.state.until { !it.loading }
        vm.openImport()
        vm.onImportText("-----BEGIN PGP PRIVATE KEY BLOCK-----")
        vm.submitImport()
        assertTrue(routes.calls("POST /api/pgp/keyring").isEmpty())
        val key = "-----BEGIN PGP PUBLIC KEY BLOCK-----\nabc\n-----END PGP PUBLIC KEY BLOCK-----"
        vm.onImportText("  $key\n")
        assertTrue(vm.state.value.importing!!.ready)
        vm.submitImport()
        vm.state.until { it.importing == null && routes.calls("GET /api/pgp/keyring").size == 2 }
        val sent = Json.parseToJsonElement(routes.calls("POST /api/pgp/keyring").single().body.readUtf8()).jsonObject
        assertEquals(key, sent["armored"]!!.jsonPrimitive.content)
        assertEquals("manual", sent["source"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a key the server refuses stays on the import page with its sentence`() = runTest {
        routes.on("GET /api/pgp/keys", 200, """{"keys":[]}""")
        routes.on("GET /api/pgp/keyring", 200, """{"keys":[]}""")
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("POST /api/pgp/keyring", 400, """{"error":"Clé illisible","code":"invalid_key"}""")
        val vm = pgp()
        vm.state.until { !it.loading }
        vm.openImport()
        vm.onImportText("-----BEGIN PGP PUBLIC KEY BLOCK-----\nzz")
        vm.submitImport()
        val imp = vm.state.until { it.importing?.saving == false && it.importing?.detail != null }.importing!!
        assertEquals("Clé illisible", imp.detail)
        assertTrue(imp.ready)
    }
}

