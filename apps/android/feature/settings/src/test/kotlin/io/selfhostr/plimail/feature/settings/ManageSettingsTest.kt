package io.selfhostr.plimail.feature.settings

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AutoreplyApi
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.endpoints.RulesApi
import io.selfhostr.plimail.api.endpoints.SieveApi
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

private fun sieve(placement: String, exists: Boolean = true) = """
    {"supported":true,"implementation":"Dovecot","extensions":[],"scripts":[],"active":"plimail","otherActive":null,"placement":"$placement",
     "canInclude":true,"plimail":{"exists":$exists,"managed":true,"rules":[],"vacation":null,"content":null}}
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

    private fun account(id: String) = AccountFormViewModel(SavedStateHandle(mapOf("id" to id)), mock.api<AccountsApi>(), mock.api<SieveApi>())
    private fun rules() = RulesViewModel(mock.api<RulesApi>(), mock.api<AccountsApi>())
    private fun rule(id: String?) = RuleEditViewModel(SavedStateHandle(if (id == null) emptyMap() else mapOf("id" to id)), mock.api<RulesApi>(), mock.api<AccountsApi>())

    // Accounts

    @Test
    fun `a failed test says the code in French, not the server's text`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("a")}]")
        routes.on("POST /api/accounts/test", 200, """{"ok":true,"imap":{"ok":false,"code":"auth_failed","error":"Mot de passe refusé"},"smtp":null}""")
        val vm = account("a")
        vm.state.until { !it.loading && it.form.email.isNotEmpty() }
        vm.test()
        val r = vm.state.until { it.result != null }.result!!
        assertFalse(r.ok)
        assertEquals(SettingsError.ProbeAuthFailed, r.error)
        assertEquals("a", body(routes.calls("POST /api/accounts/test").single())["accountId"]!!.jsonPrimitive.content)
    }

    @Test
    fun `editing sends the changed servers without the address, an empty password is not sent`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("a")}]")
        routes.on("PUT /api/accounts/a", 200, acct("a"))
        val vm = account("a")
        val loaded = vm.state.until { !it.loading && it.form.email.isNotEmpty() }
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

    private suspend fun removal(sieve: String, answer: String): AccountFormViewModel {
        routes.on("GET /api/accounts", 200, "[${acct("a")}]")
        routes.on("GET /api/sieve/a", 200, sieve)
        routes.on("DELETE /api/accounts/a", 200, answer)
        val vm = account("a")
        vm.state.until { !it.loading && it.form.email.isNotEmpty() }
        vm.askDelete()
        return vm
    }

    private fun asked() = routes.calls("DELETE /api/accounts/a").single().requestUrl!!.queryParameter("serverFilters")

    @Test
    fun `removing an account also stops its filters on the server, unless unticked`() = runTest {
        val vm = removal(sieve("active"), """{"ok":true,"serverFilters":"off"}""")
        assertTrue(vm.state.value.offersStop && vm.state.value.stopFilters)
        vm.delete()
        assertFalse(vm.state.until { it.done }.filtersLeft)
        assertEquals("off", asked())
    }

    @Test
    fun `unticked, the server is not asked to stop anything`() = runTest {
        val vm = removal(sieve("included"), """{"ok":true}""")
        vm.setStopFilters(false)
        vm.delete()
        assertFalse(vm.state.until { it.done }.filtersLeft)
        assertNull(asked())
    }

    @Test
    fun `nothing is offered where nothing of Plimail runs, or for a Google account`() = runTest {
        for (status in listOf(sieve("inactive"), sieve("active", exists = false), """{"supported":false,"reason":"unreachable"}""")) {
            routes.reset("GET /api/sieve/a")
            assertFalse(removal(status, """{"ok":true}""").state.until { !it.offersStop }.offersStop)
        }
        routes.reset("GET /api/accounts")
        routes.on("GET /api/accounts", 200, "[${acct("g", ""","oauth_provider":"google"""")}]")
        val google = account("g")
        google.state.until { !it.loading && it.form.email.isNotEmpty() }
        google.askDelete()
        assertFalse(google.state.value.offersStop)
        assertTrue(routes.calls("GET /api/sieve/g").isEmpty())
    }

    @Test
    fun `filters that could not be stopped are said before the screen closes`() = runTest {
        val vm = removal(sieve("active"), """{"ok":true,"serverFilters":"failed"}""")
        vm.delete()
        assertFalse(vm.state.until { it.filtersLeft }.done)
        vm.filtersLeftRead()
        assertTrue(vm.state.value.done)
    }

    @Test
    fun `a refusal of the server reads in the app's words, never in its English`() = runTest {
        routes.on("GET /api/accounts", 200, "[${acct("a")}]")
        routes.on("PUT /api/accounts/a", 400, """{"error":"Fields cannot contain control characters"}""")
        val vm = account("a")
        vm.state.until { !it.loading && it.form.email.isNotEmpty() }
        vm.save()
        val s = vm.state.until { it.error != null }
        assertEquals(SettingsError.Save, s.error)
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

