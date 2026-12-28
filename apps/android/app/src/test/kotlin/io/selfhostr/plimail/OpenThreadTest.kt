package io.selfhostr.plimail

import android.app.Application
import androidx.navigation.NavHostController
import androidx.navigation.compose.ComposeNavigator
import androidx.navigation.compose.composable
import androidx.navigation.createGraph
import androidx.navigation.toRoute
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.ui.ChatFocus
import io.selfhostr.plimail.feature.chat.ChatPostDestination
import io.selfhostr.plimail.feature.chat.ChatThreadDestination
import kotlinx.serialization.Serializable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@Serializable
internal data object OpenThreadHome

/** A tapped chat notification opens its own conversation, whatever is on screen: a reply must never go to the one below. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class OpenThreadTest {
    private val ben = ChatThreadDestination("ben", "Ben", "direct")
    private val general = ChatThreadDestination("general", "General", "")

    private val nav = NavHostController(ApplicationProvider.getApplicationContext()).apply {
        navigatorProvider.addNavigator(ComposeNavigator())
        graph = createGraph(startDestination = OpenThreadHome) {
            composable<OpenThreadHome> {}
            composable<ChatThreadDestination> {}
            composable<ChatPostDestination> {}
        }
    }

    private fun shown() = checkNotNull(nav.currentBackStackEntry).toRoute<ChatThreadDestination>().id

    @Test
    fun `another conversation is open - the new one opens on its own screen, over it`() {
        nav.navigate(ben)
        val before = checkNotNull(nav.currentBackStackEntry).id
        nav.openThread(general)
        assertEquals("general", shown())
        // Its own entry, so its own view model: the one of the first conversation is not reused.
        assertNotEquals(before, checkNotNull(nav.currentBackStackEntry).id)
        nav.popBackStack()
        assertEquals("ben", shown())
        assertEquals(before, checkNotNull(nav.currentBackStackEntry).id)
    }

    @Test
    fun `the same conversation is open - its screen stays and is told`() {
        nav.navigate(general.copy(kind = "team"))
        val before = checkNotNull(nav.currentBackStackEntry).id
        val told = mutableListOf<String>()
        val scope = CoroutineScope(Dispatchers.Unconfined)
        scope.launch { ChatFocus.entered.collect { told += it } }
        nav.openThread(general)
        scope.cancel()
        assertEquals(before, checkNotNull(nav.currentBackStackEntry).id)
        assertEquals(listOf("general"), told)
    }

    @Test
    fun `a post or no conversation is open - the conversation opens`() {
        nav.openThread(general)
        assertEquals("general", shown())
        nav.navigate(ChatPostDestination("general", "General", "post"))
        nav.openThread(general)
        assertEquals("general", shown())
    }
}
