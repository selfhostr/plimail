package io.selfhostr.plimail

import android.app.Application
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavHostController
import androidx.navigation.compose.ComposeNavigator
import androidx.navigation.compose.composable
import androidx.navigation.createGraph
import androidx.navigation.navigation
import androidx.navigation.toRoute
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.ui.share.Outgoing
import io.selfhostr.plimail.core.ui.share.SharedItem
import io.selfhostr.plimail.feature.agenda.AgendaDestination
import io.selfhostr.plimail.feature.chat.ChatGraph
import io.selfhostr.plimail.feature.chat.ChatListDestination
import io.selfhostr.plimail.feature.chat.ChatThreadDestination
import io.selfhostr.plimail.feature.chat.ShareDestination
import io.selfhostr.plimail.feature.chat.shareOwner
import io.selfhostr.plimail.feature.compose.ComposeDestination
import io.selfhostr.plimail.feature.maillist.InboxDestination
import io.selfhostr.plimail.feature.maillist.MailGraph
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The app's own moves (ShareNavigation.kt) on its own destinations: a share is never lost under a change of tab. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class ShareNavigationTest {
    private val nav = NavHostController(ApplicationProvider.getApplicationContext()).apply {
        navigatorProvider.addNavigator(ComposeNavigator())
        graph = createGraph(startDestination = MailGraph) {
            navigation<MailGraph>(startDestination = InboxDestination) { composable<InboxDestination> {} }
            composable<AgendaDestination> {}
            composable<ShareDestination> {}
            composable<ComposeDestination> {}
            navigation<ChatGraph>(startDestination = ChatListDestination) {
                composable<ChatListDestination> {}
                composable<ChatThreadDestination> {}
            }
        }
    }
    private val reopened = mutableListOf<String>()
    private val alice = ChatThreadDestination("A", "Alice", "direct")
    private val bob = ChatThreadDestination("B", "Bob", "direct")

    private fun thread() = nav.currentBackStackEntry!!.toRoute<ChatThreadDestination>().id
    private fun onShare() = nav.currentBackStackEntry!!.destination.hasRoute(ShareDestination::class)

    @Test
    fun `sent to B while A was open - B gets its own screen`() {
        nav.openTab(MainTab.Chat, reopened::addAll)
        nav.navigate(alice)
        val a = nav.currentBackStackEntry!!.id
        nav.navigate(ShareDestination("s1"))
        nav.shareSent(bob, reopened::addAll)
        assertEquals("B", thread())
        assertNotEquals(a, nav.currentBackStackEntry!!.id)
        assertTrue(reopened.isEmpty())
        assertTrue(nav.canOpenShare())
    }

    @Test
    fun `one share screen at a time`() {
        assertTrue(nav.canOpenShare())
        nav.navigate(ShareDestination("s1"))
        assertFalse(nav.canOpenShare())
        nav.shareSent(null, reopened::addAll)
        assertTrue(nav.canOpenShare())
        assertTrue(nav.currentBackStackEntry!!.destination.hasRoute(ChatListDestination::class))
    }

    @Test
    fun `a chat notification over a share screen - back returns to the share`() {
        nav.navigate(ShareDestination("s1"))
        nav.openChat(bob, reopened::addAll)
        assertEquals("B", thread())
        nav.popBackStack()
        assertTrue(onShare())
        assertTrue(reopened.isEmpty())
    }

    @Test
    fun `a chat notification over a mail begun from a share - back returns to the mail`() {
        nav.navigate(ShareDestination("s1"))
        nav.shareToMail("s1")
        assertTrue(nav.canOpenShare())
        nav.openChat(bob, reopened::addAll)
        nav.popBackStack()
        assertEquals("s1", nav.currentBackStackEntry!!.toRoute<ComposeDestination>().sharedId)
    }

    @Test
    fun `without a share, a chat notification goes through the tab`() {
        nav.openChat(bob, reopened::addAll)
        nav.popBackStack()
        assertTrue(nav.currentBackStackEntry!!.destination.hasRoute(ChatListDestination::class))
    }

    @Test
    fun `any other tab gives the unfinished shares back to open again`() {
        nav.shareToMail("s1")
        nav.navigate(ShareDestination("s2"))
        nav.openTab(MainTab.Agenda, reopened::addAll)
        assertEquals(listOf("s2", "s1"), reopened)
        assertTrue(nav.currentBackStackEntry!!.destination.hasRoute(AgendaDestination::class))
        assertTrue(nav.canOpenShare())
    }

    @Test
    fun `sent over a draft being written - the draft stays`() {
        nav.navigate(ComposeDestination())
        nav.navigate(ShareDestination("s1"))
        nav.shareSent(bob, reopened::addAll)
        assertTrue(nav.currentBackStackEntry!!.destination.hasRoute(ComposeDestination::class))
        assertTrue(reopened.isEmpty())
    }

    @Test
    fun `only its own account sees a share`() {
        val session = StoredSession("https://s.ch", "t", "d1", "noe")
        val items = listOf(
            SharedItem("new", 1), SharedItem("mine", 2, owner = session.shareOwner), SharedItem("other", 3, owner = "https://s.ch|lea"),
            SharedItem("shown", 4, owner = session.shareOwner, toOpen = false), SharedItem("sending", 5, owner = session.shareOwner, outgoing = Outgoing("x")),
        )
        assertEquals(listOf("new", "mine"), items.toOpen(AuthState.SignedIn(session)))
        // Signed in again on the same phone: another device id, the same account.
        assertEquals(listOf("new", "mine"), items.toOpen(AuthState.SignedIn(session.copy(deviceId = "d2"))))
        assertEquals(listOf("new"), items.toOpen(AuthState.SignedIn(session.copy(username = "x"))))
    }
}
