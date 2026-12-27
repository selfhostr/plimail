package io.selfhostr.plimail.feature.maillist

import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollToIndex
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.LocalToastSpace
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ShellChrome
import io.selfhostr.plimail.core.designsystem.ToastSpace
import io.selfhostr.plimail.core.testing.MemoryMailCache
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The real path of the bug seen on the emulator: the list read lower, a bottom tab, mails that arrive, another tab, back
 * to Courrier. The NavHost, the transitions and `onTab` are the app's (PlimailNavHost, ShareNavigation, ScreenTransitions).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class InboxTabReturnTest {
    @get:Rule
    val compose = createComposeRule()

    private val mock = MockServer(token = "plmd_test")
    private val routes = Routes(mock)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val repo = MailRepository(mock.api(), mock.api(), mock.api(), MemoryMailCache(), TestNetwork(), mock.grouping())
    private val chrome = ShellChrome()
    private lateinit var nav: NavHostController

    @After
    fun close() {
        scope.cancel()
        mock.close()
    }

    private fun mail(n: Int) = row("%08d-0000-4000-8000-000000000001".format(n), "2026-12-03T%02d:%02d:00.000Z".format(n / 60, n % 60), subject = "Sujet $n")
    // A next page exists, as on a real mailbox: the list ends with its « more » row.
    private fun page(vararg n: Int) = list(*n.map(::mail).toTypedArray(), next = "cursor-2")

    // As ShareNavigation's showTab.
    private fun openTab(route: String) {
        chrome.scrolledDown = false
        if (route == "inbox") {
            nav.popBackStack("inbox", inclusive = false)
        } else {
            nav.navigate(route) {
                popUpTo("inbox") { saveState = true }
                launchSingleTop = true
                restoreState = true
            }
        }
    }

    private fun idle(ms: Long = 600) {
        compose.mainClock.advanceTimeBy(ms)
        compose.waitForIdle()
    }

    private fun waitFor(what: String, check: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (!check()) {
            check(System.currentTimeMillis() < end) { "waited for $what" }
            compose.mainClock.advanceTimeBy(50)
            compose.waitForIdle()
            Thread.sleep(20)
        }
    }

    private fun shown(text: String) = runCatching { compose.onNodeWithText(text).assertIsDisplayed() }.isSuccess

    private val created = mutableListOf<InboxViewModel>()

    /** The view model as the app gets it: one per entry of the back stack, made by the entry's own store. */
    private fun start(): InboxViewModel {
        routes.on("GET /api/accounts", 200, "[${account(ACCOUNT_A, "Noé", "noe@exemple.ch", "#7da9ff")}]")
        routes.on("GET /api/mail/messages", 200, page(*(40 downTo 1).toList().toIntArray()))
        val undo = UndoCenter(scope, windowMs = 300)
        compose.setContent {
            PlimailTheme {
                CompositionLocalProvider(LocalShellChrome provides chrome, LocalToastSpace provides remember { ToastSpace() }) {
                    nav = rememberNavController()
                    NavHost(
                        nav, "inbox", Modifier.fillMaxSize(),
                        enterTransition = { fadeIn(tween(220)) },
                        exitTransition = { fadeOut(snap(delayMillis = 220)) },
                        popEnterTransition = { EnterTransition.None },
                        popExitTransition = { fadeOut(tween(220)) },
                    ) {
                        composable("inbox") {
                            val vm = androidx.lifecycle.viewmodel.compose.viewModel {
                                InboxViewModel(repo, { NOON }, undo).also { created += it }
                            }
                            InboxRoute({}, {}, {}, {}, { openTab(if (it.name == "Agenda") "agenda" else "chat") }, vm)
                        }
                        composable("agenda") { Box(Modifier.fillMaxSize()) { Text("Agenda") } }
                        composable("chat") { Box(Modifier.fillMaxSize()) { Text("Messagerie") } }
                    }
                }
            }
        }
        compose.waitForIdle()
        return created.single()
    }

    private fun readLower() {
        waitFor("the list") { shown("Sujet 40") }
        compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.VerticalScrollAxisRange)).performScrollToIndex(20)
        waitFor("the scroll") { shown("Sujet 20") }
        chrome.scrolledDown = true
    }

    private fun threeMails() = page(43, 42, 41, *(40 downTo 1).toList().toIntArray())

    /** The read comes after the return: the count arrives while the list shows. */
    @Test
    fun theCountComesBackWithTheTabs() {
        val vm = start()
        readLower()
        openTab("agenda")
        waitFor("Agenda") { shown("Agenda") }
        idle()
        routes.replace("GET /api/mail/messages", 200, threeMails())
        openTab("chat")
        waitFor("Messagerie") { shown("Messagerie") }
        idle()
        openTab("inbox")
        waitFor("the list again") { shown("Sujet 20") }
        assertEquals("one view model for the entry", 1, created.size)
        waitFor("the read") { vm.state.value.rows.size == 43 }
        idle(2_000)
        compose.onNodeWithTag("newMail").assertIsDisplayed()
        compose.onNodeWithText("3 nouveaux messages").assertIsDisplayed()
    }

    /** The read comes while another tab shows (a push, a sync): the count is already there at the return. */
    @Test
    fun theCountReadWhileAwaySurvivesTheReturn() {
        val vm = start()
        readLower()
        openTab("agenda")
        waitFor("Agenda") { shown("Agenda") }
        idle()
        routes.replace("GET /api/mail/messages", 200, threeMails())
        kotlinx.coroutines.runBlocking { repo.loadFirst(io.selfhostr.plimail.feature.maillist.data.Mailbox.Unified) }
        waitFor("the count") { vm.state.value.newMails == 3 }
        openTab("chat")
        waitFor("Messagerie") { shown("Messagerie") }
        idle()
        openTab("inbox")
        waitFor("the list again") { shown("Sujet 20") }
        assertEquals("one view model for the entry", 1, created.size)
        idle(2_000)
        compose.onNodeWithTag("newMail").assertIsDisplayed()
    }

    /** The read lands in the middle of the transition back: rows first, the count right after. */
    @Test
    fun theCountReadDuringTheTransitionBackIsShown() {
        val vm = start()
        readLower()
        openTab("agenda")
        waitFor("Agenda") { shown("Agenda") }
        idle()
        openTab("chat")
        waitFor("Messagerie") { shown("Messagerie") }
        idle()
        routes.replace("GET /api/mail/messages", 200, threeMails())
        openTab("inbox")
        compose.mainClock.advanceTimeBy(60)
        kotlinx.coroutines.runBlocking { repo.loadFirst(io.selfhostr.plimail.feature.maillist.data.Mailbox.Unified) }
        compose.mainClock.advanceTimeBy(60)
        waitFor("the read") { vm.state.value.rows.size == 43 }
        idle(2_000)
        compose.onNodeWithTag("newMail").assertIsDisplayed()
    }
}
