package io.selfhostr.plimail.feature.settings

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The steps of adding an account: what each shows, and what its buttons do. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class AccountSignInScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val done = mutableListOf<String>()
    private val opened = mutableListOf<String>()
    private var browser = true
    private var state by mutableStateOf(AccountSignInUiState(email = "lea@outlook.com"))

    private val actions = object : AccountSignInActions {
        override fun close() { done += "close" }
        override fun restart() { done += "restart" }
        override fun checkNow() { done += "check" }
        override fun changeAddress() { done += "address" }
        override fun retryConnection() { done += "retry" }
    }

    private fun show(step: SignInStep, repair: Boolean = false) {
        state = state.copy(step = step, repair = repair)
        compose.setContent {
            val links = object : UriHandler {
                override fun openUri(uri: String) {
                    require(browser)
                    opened += uri
                }
            }
            CompositionLocalProvider(LocalUriHandler provides links) { PlimailTheme { AccountSignInScreen(state, actions) } }
        }
    }

    private fun shot(name: String) = compose.onRoot().captureRoboImage("build/outputs/roborazzi/settings_signin_$name.png")

    @Test
    fun `the code is large, copied, and Microsoft's page opens`() {
        show(SignInStep.Code("ABCD1234", "https://www.microsoft.com/link"))
        compose.onNodeWithContentDescription("Code à saisir chez Microsoft : A B C D 1 2 3 4").assertIsDisplayed()
        shot("code")
        compose.onNodeWithTag("signInOpen").performClick()
        assertEquals(listOf("https://www.microsoft.com/link"), opened)
        compose.onNodeWithTag("signInCopy").performClick()
        compose.onNodeWithText("Copié").assertIsDisplayed()
    }

    @Test
    fun `without a browser the page's address is given`() {
        browser = false
        show(SignInStep.Code("ABCD1234", "https://www.microsoft.com/link"))
        compose.onNodeWithTag("signInOpen").performClick()
        compose.onNodeWithText("Aucun navigateur ne peut ouvrir cette page. Ouvrez https://www.microsoft.com/link sur un autre appareil.").assertIsDisplayed()
    }

    @Test
    fun `a lost network says so and can be hurried`() {
        show(SignInStep.Code("ABCD1234", "https://www.microsoft.com/link", lost = true))
        compose.onNodeWithTag("signInCheckNow").performScrollTo().performClick()
        assertEquals(listOf("check"), done)
    }

    @Test
    fun `Gmail shows its two steps, then an app password`() {
        show(SignInStep.Password(AccountForm(email = "lea@gmail.com", imapHost = "imap.gmail.com"), google = true))
        compose.onNodeWithText("1. Activer la validation en deux étapes").performClick()
        compose.onNodeWithText("2. Créer un mot de passe d’application").performClick()
        assertEquals(listOf(GOOGLE_TWO_STEPS_URL, GOOGLE_APP_PASSWORDS_URL), opened)
        compose.onNodeWithText("Mot de passe d’application").assertIsDisplayed()
        shot("google")
    }

    @Test
    fun `no Microsoft step has a password field`() {
        val steps = listOf(
            SignInStep.Unavailable(work = true), SignInStep.Unavailable(work = false), SignInStep.OnWeb("https://mail.exemple.ch/settings/accounts"),
            SignInStep.Code(null, null), SignInStep.ImapOff("a"), SignInStep.Connecting, SignInStep.Preparing,
        ) + SignInFailure.entries.map { SignInStep.Failed(it) }
        show(steps.first())
        for (step in steps) {
            state = state.copy(step = step)
            compose.waitForIdle()
            assertTrue("$step", compose.onAllNodesWithTag("signInPassword").fetchSemanticsNodes().isEmpty())
        }
    }

    @Test
    fun `Microsoft 365 without an app sends to the administrator`() {
        show(SignInStep.Unavailable(work = true))
        compose.onNodeWithText("lea@outlook.com est un compte professionnel Microsoft 365. L’administrateur de ce serveur doit d’abord activer Microsoft 365.").assertIsDisplayed()
        compose.onNodeWithText("Changer d’adresse").performClick()
        assertEquals(listOf("address"), done)
    }

    @Test
    fun `an account signed in again has no other address`() {
        show(SignInStep.Unavailable(work = false), repair = true)
        assertTrue(compose.onAllNodesWithText("Changer d’adresse").fetchSemanticsNodes().isEmpty())
        compose.onNodeWithText("Fermer").performClick()
        assertEquals(listOf("close"), done)
    }

    @Test
    fun `failures have a sentence and the right button`() {
        show(SignInStep.Failed(SignInFailure.WrongAccount, "a@live.com", "b@live.com"))
        compose.onNodeWithText("Vous vous êtes connecté avec a@live.com, pas avec b@live.com. Recommencez avec le bon compte.").assertIsDisplayed()
        compose.onNodeWithText("Recommencer").performClick()
        state = state.copy(step = SignInStep.Failed(SignInFailure.Expired))
        compose.onNodeWithText("Nouveau code").performClick()
        state = state.copy(step = SignInStep.Failed(SignInFailure.Exists))
        compose.onNodeWithText("Fermer").performClick()
        assertEquals(listOf("restart", "restart", "close"), done)
    }

    @Test
    fun `IMAP off explains itself and is tried again`() {
        show(SignInStep.ImapOff("a"))
        shot("imap_off")
        compose.onNodeWithText("Ouvrir Outlook.com").performClick()
        compose.onNodeWithTag("signInRetry").performClick()
        assertEquals(listOf(OUTLOOK_URL), opened)
        assertEquals(listOf("retry"), done)
    }

    @Test
    fun `a copied code is marked as a secret`() {
        assertTrue(secretClip("ABCD1234").description.extras.getBoolean("android.content.extra.IS_SENSITIVE"))
    }

    @Test
    fun `the code leaves the clipboard, but not what was copied since`() {
        val context = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        val system = context.getSystemService(android.content.ClipboardManager::class.java)
        val clipboard = SignInClipboard(context)
        system.setPrimaryClip(secretClip("ABCD1234"))
        clipboard.forgetCode()
        assertTrue(!system.hasPrimaryClip())
        system.setPrimaryClip(android.content.ClipData.newPlainText("", "autre chose"))
        clipboard.forgetCode()
        assertEquals("autre chose", system.primaryClip!!.getItemAt(0).text)
    }
}
