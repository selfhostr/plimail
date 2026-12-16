package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AutoreplyApi
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.endpoints.RulesApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private fun acct(id: String, extra: String = "") = """
    {"id":"$id","name":"Compte $id","email_address":"$id@exemple.ch","color":"#7da9ff","protocol":"imap",
     "imap_host":"imap.exemple.ch","imap_port":993,"imap_tls":true,"smtp_host":"smtp.exemple.ch","smtp_port":587,
     "smtp_tls":"STARTTLS","auth_user":"$id","imap_skip_tls_verify":false,"oauth_public_client":false,
     "include_in_unified_inbox":true,"notifications_muted":false,"notificationFolders":["INBOX"],"folder_mappings":{},
     "signature_enabled":true,"categorization_enabled":false,"auto_cc_addresses":[],"auto_bcc_addresses":[],"aliases":[]$extra}
""".trimIndent()

private fun body(r: RecordedRequest): JsonObject = Json.parseToJsonElement(r.body.readUtf8()).jsonObject

private fun ruleRow(id: String, enabled: Boolean, conditions: String, actions: String) = """
    {"id":"$id","user_id":"u","account_id":null,"name":"Règle $id","enabled":$enabled,"stop_processing":false,"priority":0,
     "condition_logic":"AND","conditions":$conditions,"actions":$actions,"created_at":"2026-01-01T10:00:00Z","updated_at":"2026-01-01T10:00:00Z"}
""".trimIndent()

private const val SIMPLE_CONDITIONS = """[{"field":"from","operator":"contains","value":"promo"}]"""
private const val SIMPLE_ACTIONS = """[{"type":"archive"}]"""

/** A condition the form has no field for: the rule must be kept whole. */
private const val ODD_CONDITIONS = """[{"field":"size","operator":"greater_than","value":"1000000"}]"""

class ManageSettingsTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)

    @AfterEach
    fun close() = mock.close()

    private fun account(id: String?) = AccountFormViewModel(SavedStateHandle(if (id == null) emptyMap() else mapOf("id" to id)), mock.api<AccountsApi>())
    private fun rules() = RulesViewModel(mock.api<RulesApi>(), mock.api<AccountsApi>())
    private fun rule(id: String?) = RuleEditViewModel(SavedStateHandle(if (id == null) emptyMap() else mapOf("id" to id)), mock.api<RulesApi>(), mock.api<AccountsApi>())

    // Accounts

    @Test
    fun `autodiscover fills the servers, test sends them, and add posts the account`() = runTest {
        routes.on(
            "POST /api/accounts/autodiscover", 200,
            """{"source":"ispdb","domain":"exemple.ch","imap":{"host":"imap.exemple.ch","port":993,"tls":"SSL"},
                "smtp":{"host":"smtp.exemple.ch","port":587,"tls":"STARTTLS"},"username":"noe","smtpUsername":null,"oauth":null,"caldavUrl":null}""",
        )
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":true},"smtp":{"ok":true}}""")
        routes.on("POST /api/accounts", 200, acct("n"))
        val vm = account(null)
        vm.edit { it.copy(email = "noe@exemple.ch", password = "secret") }
        vm.discover()
        val found = vm.state.until { !it.discovering && it.form.imapHost.isNotEmpty() }.form
        assertEquals("imap.exemple.ch", found.imapHost)
        assertEquals("587", found.smtpPort)
        assertEquals("STARTTLS", found.smtpSecurity)
        assertEquals("noe", found.user)
        assertEquals("noe@exemple.ch", found.name)
        vm.test()
        assertTrue(vm.state.until { it.result != null }.result!!.ok)
        val test = body(routes.calls("POST /api/accounts/test").single())
        assertEquals("imap.exemple.ch", test["imap_host"]!!.jsonPrimitive.content)
        assertEquals("secret", test["auth_pass"]!!.jsonPrimitive.content)
        vm.save()
        assertTrue(vm.state.until { it.done }.done)
        val sent = body(routes.calls("POST /api/accounts").single())
        assertEquals("noe@exemple.ch", sent["email_address"]!!.jsonPrimitive.content)
        assertEquals("993", sent["imap_port"]!!.jsonPrimitive.content)
        assertEquals("STARTTLS", sent["smtp_tls"]!!.jsonPrimitive.content)
        assertEquals("noe", sent["auth_user"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a failed test shows the server's sentence and an OAuth provider is pointed to the web`() = runTest {
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":false,"code":"auth_failed","error":"Mot de passe refusé"},"smtp":null}""")
        routes.on(
            "POST /api/accounts/autodiscover", 200,
            """{"source":"wellknown","domain":"gmail.com","imap":{"host":"imap.gmail.com","port":993,"tls":"SSL"},
                "smtp":{"host":"smtp.gmail.com","port":465,"tls":"SSL"},"username":"a@gmail.com","smtpUsername":null,"oauth":"google","caldavUrl":null}""",
        )
        val vm = account(null)
        vm.edit { it.copy(email = "a@gmail.com", password = "x", imapHost = "imap.gmail.com") }
        vm.discover()
        assertEquals("google", vm.state.until { !it.discovering && it.oauthProvider != null }.oauthProvider)
        vm.test()
        val r = vm.state.until { it.result != null }.result!!
        assertFalse(r.ok)
        assertEquals("Mot de passe refusé", r.message)
    }

    @Test
    fun `editing sends the changed servers without the address, an empty password is not sent`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("a")}]")
        routes.on("PUT /api/accounts/a", 200, acct("a"))
        val vm = account("a")
        val loaded = vm.state.until { !it.loading && it.form.email.isNotEmpty() }
        assertFalse(loaded.isNew)
        assertEquals("STARTTLS", loaded.form.smtpSecurity)
        vm.edit { it.copy(imapHost = "autre.exemple.ch") }
        vm.save()
        vm.state.until { it.done }
        val sent = body(routes.calls("PUT /api/accounts/a").single())
        assertEquals("autre.exemple.ch", sent["imap_host"]!!.jsonPrimitive.content)
        assertNull(sent["email_address"])
        assertNull(sent["auth_pass"])
    }

    @Test
    fun `an OAuth account sends its names only`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("g", ""","oauth_provider":"google"""")}]")
        routes.on("PUT /api/accounts/g", 200, acct("g"))
        val vm = account("g")
        assertTrue(vm.state.until { !it.loading && it.form.email.isNotEmpty() }.form.oauthLocked)
        vm.edit { it.copy(name = "Perso") }
        vm.save()
        vm.state.until { it.done }
        val sent = body(routes.calls("PUT /api/accounts/g").single())
        assertEquals("Perso", sent["name"]!!.jsonPrimitive.content)
        assertNull(sent["imap_host"])
        assertNull(sent["smtp_host"])
    }

    @Test
    fun `deleting an account needs the confirmation, then calls accounts_delete`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("a")}]")
        routes.on("DELETE /api/accounts/a", 200, """{"ok":true}""")
        val vm = account("a")
        vm.state.until { !it.loading && it.form.email.isNotEmpty() }
        vm.delete()
        assertTrue(routes.calls("DELETE /api/accounts/a").isEmpty())
        vm.askDelete()
        assertTrue(vm.state.value.confirmDelete)
        vm.delete()
        assertTrue(vm.state.until { it.done }.done)
        assertEquals(1, routes.calls("DELETE /api/accounts/a").size)
    }

    @Test
    fun `a refusal of the server is shown as its own sentence`() = runTest {
        routes.on("POST /api/accounts", 400, """{"error":"Adresse déjà utilisée"}""")
        val vm = account(null)
        vm.edit { it.copy(email = "noe@exemple.ch", password = "x", imapHost = "imap.exemple.ch") }
        vm.save()
        val s = vm.state.until { it.error != null }
        assertEquals("Adresse déjà utilisée", s.detail)
        assertFalse(s.done)
    }

    // Rules

    @Test
    fun `a rule the form cannot show is listed, switched with its conditions untouched, and deleted`() = runTest {
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/rules", 200, "[${ruleRow("r1", false, ODD_CONDITIONS, SIMPLE_ACTIONS)}]")
        routes.on("PUT /api/rules/r1", 200, ruleRow("r1", true, ODD_CONDITIONS, SIMPLE_ACTIONS))
        routes.on("DELETE /api/rules/r1", 200, """{"ok":true}""")
        val list = rules()
        list.load()
        val s = list.state.until { !it.loading && it.rules.isNotEmpty() }
        assertEquals("Règle r1", s.rules.single().name)
        list.setEnabled("r1", true)
        list.state.until { it.rules.single().enabled && "r1" !in it.saving }
        val sent = body(routes.calls("PUT /api/rules/r1").single())
        assertTrue(sent["enabled"]!!.jsonPrimitive.boolean)
        assertEquals(
            Json.parseToJsonElement(ODD_CONDITIONS),
            sent["conditions"],
        )
        val edit = rule("r1")
        val e = edit.state.until { !it.loading && it.name.isNotEmpty() }
        assertNull(e.draft)
        edit.askDelete()
        edit.delete()
        assertTrue(edit.state.until { it.done }.done)
        assertEquals(1, routes.calls("DELETE /api/rules/r1").size)
    }

    @Test
    fun `a failed switch goes back`() = runTest {
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/rules", 200, "[${ruleRow("r1", false, SIMPLE_CONDITIONS, SIMPLE_ACTIONS)}]")
        routes.on("PUT /api/rules/r1", 500, """{"error":"boom"}""")
        val list = rules()
        list.load()
        list.state.until { it.rules.isNotEmpty() }
        list.setEnabled("r1", true)
        val s = list.state.until { it.error != null && "r1" !in it.saving }
        assertFalse(s.rules.single().enabled)
    }

    @Test
    fun `the form reads a simple rule and writes it back as the server expects`() = runTest {
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/rules", 200, "[${ruleRow("r1", true, SIMPLE_CONDITIONS, SIMPLE_ACTIONS)}]")
        routes.on("PUT /api/rules/r1", 200, ruleRow("r1", true, SIMPLE_CONDITIONS, SIMPLE_ACTIONS))
        val vm = rule("r1")
        val draft = vm.state.until { !it.loading && it.draft != null && it.draft!!.name.isNotEmpty() }.draft!!
        assertEquals("promo", draft.conditions.single().value)
        vm.edit { it.copy(stop = true, actions = listOf(RuleAction("move", "Promos"))) }
        vm.save()
        vm.state.until { it.done }
        val sent = body(routes.calls("PUT /api/rules/r1").single())
        assertEquals("AND", sent["conditionLogic"]!!.jsonPrimitive.content)
        assertTrue(sent["stopProcessing"]!!.jsonPrimitive.boolean)
        val action = (sent["actions"] as JsonArray).single().jsonObject
        assertEquals("move", action["type"]!!.jsonPrimitive.content)
        assertEquals("Promos", action["value"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a new rule needs a name and a value before it is created`() = runTest {
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("POST /api/rules", 201, ruleRow("n", true, SIMPLE_CONDITIONS, SIMPLE_ACTIONS))
        val vm = rule(null)
        vm.state.until { !it.loading }
        vm.save()
        assertEquals(RuleProblem.Name, vm.state.value.problem)
        vm.edit { it.copy(name = "Promos") }
        vm.save()
        assertEquals(RuleProblem.ConditionValue, vm.state.value.problem)
        assertTrue(routes.calls("POST /api/rules").isEmpty())
        vm.changeCondition(0) { it.copy(value = "promo") }
        vm.save()
        vm.state.until { it.done }
        val sent = body(routes.calls("POST /api/rules").single())
        assertEquals("Promos", sent["name"]!!.jsonPrimitive.content)
        assertEquals("from", (sent["conditions"] as JsonArray).single().jsonObject["field"]!!.jsonPrimitive.content)
    }

    // Labels

    @Test
    fun `labels are created, renamed and recoloured, and deleted after a confirmation`() = runTest {
        val l = """{"id":"l1","name":"Factures","color":"#3b82f6","keyword":"label1","created_at":"2026-01-01T10:00:00Z"}"""
        routes.on("GET /api/labels", 200, """{"labels":[$l]}""")
        routes.on("POST /api/labels", 201, """{"label":$l}""")
        routes.on("PATCH /api/labels/l1", 200, """{"label":$l}""")
        routes.on("DELETE /api/labels/l1", 200, """{"ok":true}""")
        val vm = LabelsViewModel(mock.api<LabelsApi>())
        val item = vm.state.until { !it.loading && it.labels.isNotEmpty() }.labels.single()
        vm.create()
        vm.onName("  Voyages ")
        vm.onColor("#22c55e")
        vm.save()
        vm.state.until { it.editing == null && !it.saving }
        val created = body(routes.calls("POST /api/labels").single())
        assertEquals("Voyages", created["name"]!!.jsonPrimitive.content)
        assertEquals("#22c55e", created["color"]!!.jsonPrimitive.content)
        vm.edit(item)
        vm.onName("Factures 2026")
        vm.save()
        vm.state.until { it.editing == null && !it.saving }
        assertEquals("Factures 2026", body(routes.calls("PATCH /api/labels/l1").single())["name"]!!.jsonPrimitive.content)
        vm.delete()
        assertTrue(routes.calls("DELETE /api/labels/l1").isEmpty())
        vm.askDelete(item)
        vm.delete()
        vm.state.until { it.removing == null && !it.saving && routes.calls("DELETE /api/labels/l1").size == 1 }
    }

    // Out-of-office

    private fun reply(enabled: Boolean, start: String? = null, end: String? = null) = """
        {"accountId":"a","enabled":$enabled,"startDate":${start?.let { "\"$it\"" }},"endDate":${end?.let { "\"$it\"" }},"timeZone":"Europe/Zurich",
         "subjectMode":"custom","subject":"Absent","bodyText":"Je reviens","bodyHtml":null,"intervalDays":4,"mode":"sieve",
         "engine":"sieve","engineReason":null,"updatedAt":"2026-01-01T10:00:00Z","sievePending":false}
    """.trimIndent()

    @Test
    fun `the out-of-office reply of an account is read and saved with its dates and mode`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("a")},${acct("b")}]")
        routes.on("GET /api/autoreply/a", 200, reply(false))
        routes.on("PUT /api/autoreply/a", 200, reply(true, "2026-12-20", "2026-12-27"))
        val vm = AutoReplyViewModel(mock.api<AutoreplyApi>(), mock.api<AccountsApi>())
        val s = vm.state.until { it.form != null }
        assertEquals("a", s.accountId)
        assertFalse(s.useDates)
        vm.edit { it.copy(enabled = true, startDate = "2026-12-20", endDate = "2026-12-27", intervalDays = 7) }
        vm.save()
        assertTrue(vm.state.until { it.saved }.useDates)
        val sent = body(routes.calls("PUT /api/autoreply/a").single())
        assertTrue(sent["enabled"]!!.jsonPrimitive.boolean)
        assertEquals("2026-12-20", sent["startDate"]!!.jsonPrimitive.content)
        assertEquals("Europe/Zurich", sent["timeZone"]!!.jsonPrimitive.content)
        assertEquals("sieve", sent["mode"]!!.jsonPrimitive.content)
        assertEquals("custom", sent["subjectMode"]!!.jsonPrimitive.content)
        assertNotNull(sent["intervalDays"])
    }

    @Test
    fun `the end of the reply never goes before its start, and the interval stays between 1 and 30`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("a")}]")
        routes.on("GET /api/autoreply/a", 200, reply(true, "2026-12-20", "2026-12-27"))
        val vm = AutoReplyViewModel(mock.api<AutoreplyApi>(), mock.api<AccountsApi>())
        vm.state.until { it.form != null }
        vm.setStart("2026-12-30")
        assertEquals("2026-12-30", vm.state.value.form!!.endDate)
        vm.setEnd("2026-12-25")
        assertEquals("2026-12-30", vm.state.value.form!!.endDate)
        vm.setEnd("2027-01-04")
        assertEquals("2027-01-04", vm.state.value.form!!.endDate)
        vm.setStart("2026-12-31")
        assertEquals("2027-01-04", vm.state.value.form!!.endDate)
        vm.setInterval(0)
        assertEquals(1, vm.state.value.form!!.intervalDays)
        vm.setInterval(31)
        assertEquals(30, vm.state.value.form!!.intervalDays)
    }

    @Test
    fun `a rule that fails to load shows the error, not an empty form`() = runTest {
        routes.on("GET /api/accounts", 200, "[]")
        routes.on("GET /api/rules", 500, """{"error":"boom"}""")
        val s = rule("r1").state.until { !it.loading }
        assertFalse(s.loaded)
        assertEquals(SettingsError.Load, s.error)
    }
}

