package io.selfhostr.plimail

import android.app.Application
import androidx.compose.material3.Text
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navigation
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.feature.agenda.AgendaDestination
import io.selfhostr.plimail.feature.contacts.ContactEditDestination
import io.selfhostr.plimail.feature.contacts.ContactsGraph
import io.selfhostr.plimail.feature.contacts.ContactsListDestination
import io.selfhostr.plimail.feature.login.LoginDestination
import io.selfhostr.plimail.feature.login.LoginGraph
import io.selfhostr.plimail.feature.maillist.InboxDestination
import io.selfhostr.plimail.feature.maillist.MailGraph
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** How long the view models of the Agenda and of the contact form live: what is being saved must not end with them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ScreenLifeTest {
    @get:Rule
    val compose = createComposeRule()

    private lateinit var nav: NavHostController
    private val log = mutableListOf<String>()

    private inner class Life(private val name: String) : ViewModel() {
        init {
            log += "$name starts"
        }

        override fun onCleared() {
            log += "$name ends"
        }
    }

    private fun start() = compose.setContent {
        nav = rememberNavController()
        NavHost(nav, MailGraph) {
            navigation<MailGraph>(startDestination = InboxDestination) { composable<InboxDestination> { Text("inbox") } }
            navigation<LoginGraph>(startDestination = LoginDestination) { composable<LoginDestination> { Text("login") } }
            composable<AgendaDestination> { viewModel { Life("agenda") }; Text("agenda") }
            navigation<ContactsGraph>(startDestination = ContactsListDestination) {
                composable<ContactsListDestination> { Text("contacts") }
                composable<ContactEditDestination> { viewModel { Life("form") }; Text("form") }
            }
        }
    }

    private fun go(what: NavHostController.() -> Unit) {
        compose.runOnIdle { nav.what() }
        compose.waitForIdle()
    }

    private fun tab(tab: MainTab) = go { openTab(tab) {} }

    /** As PlimailNavHost at a sign-out and at a sign-in. */
    private fun side(target: Any) = go { forgetTabs(); navigate(target) { popUpTo(graph.id) { inclusive = true } } }

    @Test
    fun `another tab keeps the agenda, back ends it`() {
        start()
        tab(MainTab.Agenda)
        tab(MainTab.Contacts)
        tab(MainTab.Agenda)
        assertEquals(listOf("agenda starts"), log)
        go { popBackStack() }
        assertEquals(listOf("agenda starts", "agenda ends"), log)
    }

    @Test
    fun `another tab keeps the contact form, back ends it`() {
        start()
        tab(MainTab.Contacts)
        go { navigate(ContactEditDestination("local")) }
        tab(MainTab.Agenda)
        tab(MainTab.Contacts)
        assertEquals(listOf("form starts", "agenda starts"), log)
        go { popBackStack() }
        assertEquals(listOf("form starts", "agenda starts", "form ends"), log)
    }

    @Test
    fun `a sign-out ends the agenda, on the screen or behind another tab`() {
        start()
        tab(MainTab.Agenda)
        side(LoginGraph)
        assertEquals(listOf("agenda starts", "agenda ends"), log)
        side(MailGraph)
        tab(MainTab.Agenda)
        tab(MainTab.Contacts)
        side(LoginGraph)
        side(MailGraph)
        tab(MainTab.Agenda)
        assertEquals(listOf("agenda starts", "agenda ends", "agenda starts", "agenda ends", "agenda starts"), log)
    }
}
