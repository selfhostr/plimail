package io.selfhostr.plimail.feature.rooms

import android.Manifest
import android.app.Application
import android.content.Intent
import android.os.Bundle
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.navigation.NavController
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import androidx.test.core.app.ApplicationProvider
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import java.time.Duration

@Serializable
internal data object CallAskedHome

/** The call screen on the stack is not a tap: only the user's own opens the microphone. Permissions all granted here. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class CallAskedTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val session = AuthState.SignedIn(StoredSession("https://plimail.example.test", "plmd_x", "d1", "ada"))
    private val engines = mutableListOf<FakeRoomEngine>()
    private val manager = CallManager(
        RoomsRepository(FakeRoomsApi()), RoomTicks { emptyFlow() }, RoomEngineFactory { FakeRoomEngine().also { engines += it } }, FakeHost(),
        MutableStateFlow<AuthState>(session), MutableStateFlow(true), CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
        MemoryNoiseReduction(), MutableStateFlow(true), elapsed = { 0L },
    )
    private lateinit var nav: NavController

    private fun open(intent: Intent = Intent(), state: Bundle? = null): ActivityController<ComponentActivity> {
        shadowOf(ApplicationProvider.getApplicationContext<Application>())
            .grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS, Manifest.permission.BLUETOOTH_CONNECT)
        val controller = Robolectric.buildActivity(ComponentActivity::class.java, intent).create(state)
        controller.get().setContent {
            PlimailTheme(dark = false) {
                val navController = rememberNavController().also { nav = it }
                NavHost(navController, startDestination = CallAskedHome) {
                    composable<CallAskedHome> {}
                    composable<CallDestination> {
                        val route = it.toRoute<CallDestination>()
                        CallRoute(
                            route.roomId, route.roomName, CallAsked.isBy(it), onBack = {},
                            onClose = { navController.popBackStack<CallDestination>(inclusive = true) }, onOpenShare = {}, onEditRoom = {},
                            viewModel = CallViewModel(manager, NoPhotos),
                        )
                    }
                }
            }
        }
        controller.start().resume().visible()
        settle()
        return controller
    }

    /** The frames are the rule's, the rest is the main thread's. */
    private fun settle() = repeat(3) {
        compose.waitForIdle()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(500))
    }

    private fun onCallScreen() = nav.currentDestination!!.hasRoute<CallDestination>()

    @Test
    fun `a call screen that no tap opened joins nothing until the user says so`() {
        open()
        val ids = intArrayOf(nav.graph.id, nav.graph.first { it.hasRoute<CallDestination>() }.id)
        open(
            Intent().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                .putExtra("android-support-nav:controller:deepLinkIds", ids)
                .putExtra("android-support-nav:controller:deepLinkExtras", Bundle().apply { putString("roomId", "r1"); putString("roomName", "Atelier") }),
        )
        assertTrue(onCallScreen())
        assertEquals(CallPhase.Idle, manager.state.value.phase)
        assertTrue(engines.isEmpty())
        compose.onNodeWithTag("callJoin").performClick()
        settle()
        assertEquals("r1", manager.state.value.roomId)
        assertTrue(manager.state.value.active)
    }

    @Test
    fun `the user's tap on a room joins it, once`() {
        val screen = open()
        nav.navigateToCall(CallBarTarget("r1", "Atelier"))
        settle()
        assertTrue(manager.state.value.active)
        // Left from the notification while the screen comes back from a kill: not joined again.
        val state = Bundle()
        screen.pause().stop().saveInstanceState(state)
        manager.leave()
        settle()
        val joined = engines.size
        open(state = state)
        assertEquals(joined, engines.size)
        assertEquals(CallPhase.Idle, manager.state.value.phase)
    }

    @Test
    fun `the call of the room the user is in shows without a question`() {
        open()
        manager.join("r1", "Atelier", micAllowed = true)
        settle()
        nav.navigate(CallDestination("r1", "Atelier"))
        settle()
        compose.onNodeWithTag("callScreen").assertExists()
        assertEquals(1, engines.size)
    }
}
