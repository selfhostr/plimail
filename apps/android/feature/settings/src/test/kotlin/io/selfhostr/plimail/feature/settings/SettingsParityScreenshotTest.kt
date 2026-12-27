package io.selfhostr.plimail.feature.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.lifecycle.SavedStateHandle
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AutoreplyApi
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.endpoints.RulesApi
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.lang.reflect.Proxy

/** An API whose every call fails at once: the screens below are drawn from the state they are given. */
private inline fun <reified T> offline(): T =
    Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, _ ->
        if (method.name == "toString") "offline" else throw java.io.IOException("offline")
    } as T

/** Signatures, Règles de tri, Étiquettes, Répondeur d'absence and Clés PGP as on iOS 0.1.16, light and dark. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class SettingsParityScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/parity_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/parity_${name}_dark.png")
    }

    private val signatures = listOf(SignatureItem("s1", "Travail", "Noé"), SignatureItem("s2", "Perso", "Noé"))

    @Test
    fun signatures() = shot("signatures") {
        SignaturesScreen(
            SignaturesUiState(
                signatures = signatures,
                targets = listOf(
                    SignatureTarget("a", null, "Personnel", "noe@exemple.ch", "s2", "#7da9ff"),
                    SignatureTarget("a", "al1", "Noé Atelier", "noe@atelier.ch", null, "#7da9ff"),
                    SignatureTarget("b", null, "Travail", "info@club.ch", null, "#2fd17c"),
                ),
                loading = false,
            ),
            object : SignaturesActions {},
        )
    }

    @Test
    fun signaturesEmpty() = shot("signatures_empty") { SignaturesScreen(SignaturesUiState(loading = false), object : SignaturesActions {}) }

    @Test
    fun signatureEdit() = shot("signature_edit") {
        SignatureEditScreen(SignatureEditUiState(isNew = false, name = "Travail", text = "Noé\nAtelier Martin"), object : SignatureEditActions {})
    }

    @Test
    fun signatureNew() = shot("signature_new") { SignatureEditScreen(SignatureEditUiState(isNew = true), object : SignatureEditActions {}) }

    @Test
    fun rules() = shot("rules") {
        RulesScreen(
            RulesUiState(
                rules = listOf(RuleItem("r1", "Promotions", null, true), RuleItem("r2", "Factures", "a", false)),
                accounts = mapOf("a" to "noe@exemple.ch"),
                loading = false,
            ),
            onBack = {}, onOpen = {}, onEnabled = { _, _ -> }, onRetry = {},
        )
    }

    private fun ruleVm() = RuleEditViewModel(SavedStateHandle(), offline<RulesApi>(), offline<AccountsApi>())

    @Test
    fun ruleEdit() {
        val vm = ruleVm()
        shot("rule_edit") { ruleEditScreen(vm) }
    }

    @Composable
    private fun ruleEditScreen(vm: RuleEditViewModel) {
        RuleEditScreen(
            RuleEditUiState(
                isNew = false,
                draft = RuleDraft(
                    name = "Promotions",
                    conditions = listOf(RuleCondition("from", "contains", "promo"), RuleCondition("header", "equals", "bulk", "Precedence")),
                    actions = listOf(RuleAction("move", "Archives/Promos"), RuleAction("mark_read")),
                ),
                accounts = listOf("a" to "noe@exemple.ch"),
                loaded = true,
                problem = RuleProblem.Folder,
            ),
            vm,
            onBack = {},
        )
    }

    @Test
    fun ruleLocked() {
        val vm = ruleVm()
        shot("rule_locked") { RuleEditScreen(RuleEditUiState(isNew = false, draft = null, name = "Grands messages", loaded = true), vm, onBack = {}) }
    }

    @Test
    fun labels() {
        val vm = LabelsViewModel(offline<LabelsApi>())
        shot("labels") { labelsScreen(vm) }
    }

    @Composable
    private fun labelsScreen(vm: LabelsViewModel) {
        LabelsScreen(
            LabelsUiState(labels = listOf(LabelItem("l1", "Urgent", "#ef4444"), LabelItem("l2", "Clients", "#3b82f6"), LabelItem("l3", "Perso", "#22c55e")), loading = false),
            vm,
            onBack = {},
        )
    }

    private val accounts = listOf(MailAccount("a", "Personnel", "noe@exemple.ch", "#7da9ff"), MailAccount("b", "Travail", "noe@atelier.ch", "#2fd17c"))

    @Test
    fun autoReply() {
        val vm = AutoReplyViewModel(offline<AutoreplyApi>(), offline<AccountsApi>())
        shot("autoreply") { autoReplyScreen(vm) }
    }

    @Composable
    private fun autoReplyScreen(vm: AutoReplyViewModel) {
        AutoReplyScreen(
            AutoReplyUiState(
                accounts = accounts,
                accountId = "a",
                form = AutoReplyForm(enabled = true, startDate = "2026-12-20", endDate = "2026-12-27", subject = "Absent", bodyText = "Je reviens le 28 décembre.", intervalDays = 4),
                loading = false,
            ),
            vm,
            onBack = {},
        )
    }

    @Test
    fun autoReplySaved() {
        val vm = AutoReplyViewModel(offline<AutoreplyApi>(), offline<AccountsApi>())
        shot("autoreply_saved") { autoReplySavedScreen(vm) }
    }

    @Composable
    private fun autoReplySavedScreen(vm: AutoReplyViewModel) {
        AutoReplyScreen(
            AutoReplyUiState(
                accounts = accounts,
                accountId = "b",
                form = AutoReplyForm(customSubject = false, bodyText = "", intervalDays = 1, engineReason = "Le serveur de ce compte ne gère pas Sieve : la réponse part de Plimail."),
                loading = false,
                saved = true,
            ),
            vm,
            onBack = {},
        )
    }

    private val pgp = PgpUiState(
        own = listOf(
            OwnKeyItem("k1", "3a1f90c2aabbccdd11223344556677889900eeff", listOf("noe@exemple.ch"), "Personnel", "a", auto = true, stale = false, protection = "login"),
            OwnKeyItem("k2", "0011223344556677889900aabbccddeeff001122", listOf("noe@atelier.ch", "info@atelier.ch"), null, null, auto = false, stale = false),
        ),
        keyring = listOf(
            KeyringItem("zoe@autre.ch", "AAAA1111BBBB2222CCCC3333DDDD4444EEEE5555", "wkd", false),
            KeyringItem("max@club.ch", "FFFF1111BBBB2222CCCC3333DDDD4444EEEE5555", "manual", true),
        ),
        loading = false,
    )

    @Test
    fun pgp() = shot("pgp") { PgpScreen(pgp, object : PgpActions {}) }

    @Test
    fun pgpEmpty() = shot("pgp_empty") { PgpScreen(PgpUiState(loading = false), object : PgpActions {}) }

    @Test
    fun pgpImport() = shot("pgp_import") {
        PgpImportScreen(PgpImport(text = "-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQdGBGW...", problem = R.string.settings_pgp_import_private), object : PgpActions {})
    }
}
