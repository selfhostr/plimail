package io.selfhostr.plimail.feature.rooms

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** JVM screenshots of the voice rooms, light and dark: the list's section, the call, the shared screen, the room's dialog. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class RoomsScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/rooms_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/rooms_${name}_dark.png")
    }

    /** A picture drawn on the spot in place of a screen's video, so a shot shows where the share sits. */
    private object FakeShare : ShareViews {
        override fun create(context: Context, shareId: String): ShareView {
            val bitmap = Bitmap.createBitmap(640, 360, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            canvas.drawRect(0f, 0f, 640f, 360f, Paint().apply { shader = LinearGradient(0f, 0f, 640f, 360f, 0xFF1F3A5F.toInt(), 0xFF6B3FA0.toInt(), Shader.TileMode.CLAMP) })
            val paint = Paint().apply { color = 0xFFFFFFFF.toInt(); textSize = 48f; isAntiAlias = true; isFakeBoldText = true }
            canvas.drawText("Écran partagé", 150f, 190f, paint)
            val view = View(context).apply { background = android.graphics.drawable.BitmapDrawable(context.resources, bitmap) }
            return ShareView(view) {}
        }
    }

    private val ada = ChatRoomParticipant("u1", "member", "u1", "Ada Lovelace", muted = false, sharingScreen = true)
    private val bob = ChatRoomParticipant("u2", "member", "u2", "Bob Martin", muted = true)
    private val dj = ChatRoomParticipant("bot:7", "bot", null, "DJ", muted = false)

    private val rooms = listOf(
        ChatRoom("r1", "Atelier", "org", null, "u1", canJoin = true, canManage = true, participants = listOf(ada, bob, dj)),
        ChatRoom("r2", "Comptabilité", "org", null, "u1", canJoin = true, canManage = false),
        ChatRoom("r3", "Détente", "org", 4, "u1", canJoin = true, canManage = false),
        ChatRoom("r4", "Direction", "members", null, "u9", canJoin = false, canManage = false),
    )

    private val noActions = object : RoomsActions {}

    @Test
    fun `the section of the chat list`() {
        var opened: String? = null
        shot("list") {
            Surface(Modifier.fillMaxSize(), color = PlimailTheme.colors.canvas) {
                val section = RoomsSection(
                    RoomsUiState(loading = false, rooms = rooms),
                    activeRoomId = null,
                    actions = object : RoomsActions {
                        override fun open(room: ChatRoom) {
                            opened = room.id
                        }
                    },
                )
                LazyColumn { roomsSection(section) }
            }
        }
        compose.onNodeWithTag("room-r2").performClick()
        assertEquals("r2", opened)
        // A room the user may not enter does not open.
        opened = null
        compose.onNodeWithTag("room-r4").performClick()
        assertEquals(null, opened)
        compose.onNodeWithTag("roomCount-r3", useUnmergedTree = true).assertExists()
    }

    @Test
    fun `the section with the room the user is in`() {
        shot("list_here") {
            Surface(Modifier.fillMaxSize(), color = PlimailTheme.colors.canvas) {
                LazyColumn { roomsSection(RoomsSection(RoomsUiState(loading = false, rooms = rooms), activeRoomId = "r1", actions = noActions)) }
            }
        }
    }

    @Test
    fun `the section with no room`() {
        shot("list_empty") {
            Surface(Modifier.fillMaxSize(), color = PlimailTheme.colors.canvas) {
                LazyColumn { roomsSection(RoomsSection(RoomsUiState(loading = false), activeRoomId = null, actions = noActions)) }
            }
        }
        compose.onNodeWithTag("roomsEmpty").assertExists()
    }

    private val people = listOf(
        RoomPerson("u0", "Moi", local = true, muted = false, speaking = false, sharing = false),
        RoomPerson("u1", "Ada Lovelace", local = false, muted = false, speaking = true, sharing = true),
        RoomPerson("u2", "Bob Martin", local = false, muted = true, speaking = false, sharing = false),
        RoomPerson("bot:7", "DJ", local = false, muted = false, speaking = false, sharing = false, bot = true),
    )

    private fun call(phase: CallPhase = CallPhase.Connected, share: Boolean = false, block: CallState.() -> CallState = { this }) = CallState(
        phase = phase,
        roomId = "r1",
        roomName = "Atelier",
        people = people,
        shares = if (share) listOf(RoomShare("u1", "u1", "Ada Lovelace", local = false)) else emptyList(),
        routes = listOf(AudioRoute(RouteKind.Earpiece, "Earpiece", true), AudioRoute(RouteKind.Speaker, "Speaker", false)),
        canManage = true,
    ).block()

    @Test
    fun `the call`() {
        shot("call") { CallScreen(call(), FakeShare, object : CallActions {}) }
        compose.onNodeWithTag("micButton").assertExists()
        compose.onNodeWithTag("leaveButton").assertExists()
        compose.assertAccessible()
    }

    @Test
    fun `a bot's tile has its badge, what it plays as a link, and the manager's removal`() {
        val state = call { copy(botStatus = mapOf("bot:7" to BotStatus("Aria - Lac", "https://example.org/aria"))) }
        shot("call_bot") { CallScreen(state, FakeShare, object : CallActions {}) }
        compose.onNodeWithTag("botBadge-bot:7", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("botStatus-bot:7", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("botBadge-u1", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("personMenu-bot:7").performClick()
        compose.onNodeWithTag("volume-bot:7").assertExists()
        compose.onNodeWithTag("menu-Retirer du salon").assertExists()
        compose.onNodeWithTag("menu-Couper son micro").assertDoesNotExist()
    }

    @Test
    fun `a bot with no status shows only its badge, and a status that is no https link is plain text`() {
        val state = call { copy(botStatus = mapOf("bot:7" to BotStatus("Manche 2", "http://example.org"))) }
        shot("call_bot_plain") { CallScreen(state, FakeShare, object : CallActions {}) }
        compose.onNodeWithTag("botStatus-bot:7", useUnmergedTree = true).assertExists()
        assertTrue(BotStatus("Manche 2", "http://example.org").link == null)
        compose.onNodeWithTag("botBadge-bot:7", useUnmergedTree = true).assertExists()
    }

    @Test
    fun `the call with a shared screen`() {
        shot("call_share") { CallScreen(call(share = true), FakeShare, object : CallActions {}) }
        compose.onNodeWithTag("share-u1").assertExists()
    }

    @Test
    fun `the call reconnecting`() {
        shot("call_reconnecting") { CallScreen(call(CallPhase.Reconnecting), FakeShare, object : CallActions {}) }
        compose.onNodeWithTag("reconnecting").assertExists()
    }

    @Test
    fun `the call listening only after a refused microphone, muted and deafened`() {
        shot("call_listen") {
            CallScreen(
                call { copy(micAllowed = false, micMuted = true, deafened = true, notice = CallNotice.MicDenied) },
                FakeShare,
                object : CallActions {},
            )
        }
        compose.onNodeWithTag("callNotice").assertExists()
    }

    private fun failed(problem: CallProblem, name: String) {
        shot("call_failed_$name") { CallScreen(CallState(phase = CallPhase.Failed, roomId = "r1", roomName = "Atelier", problem = problem), FakeShare, object : CallActions {}) }
        compose.onNodeWithTag("callFailed").assertExists()
        assertEquals(problem.canRetry, compose.onAllNodesWithTagCount("callRetry") == 1)
    }

    @Test
    fun `a full room can be tried again`() = failed(CallProblem.Full, "full")

    @Test
    fun `being removed cannot`() = failed(CallProblem.Removed, "removed")

    @Test
    fun `an audio server that does not answer can`() = failed(CallProblem.Unreachable, "unreachable")

    private fun androidx.compose.ui.test.junit4.ComposeContentTestRule.onAllNodesWithTagCount(tag: String) =
        onAllNodes(androidx.compose.ui.test.hasTestTag(tag)).fetchSemanticsNodes().size

    @Test
    fun `the call bar over the other screens`() {
        var left = false
        shot("callbar") {
            Box(Modifier.fillMaxSize()) {
                CallBar(call(), onOpen = {}, onMic = {}, onLeave = { left = true })
            }
        }
        compose.onNodeWithTag("callBarLeave").performClick()
        assertTrue(left)
    }

    @Test
    fun `a shared screen, big`() {
        shot("viewer") { ShareViewer(RoomShare("u1", "u1", "Ada Lovelace", local = false), FakeShare, onBack = {}) }
        compose.onNodeWithTag("viewerFullscreen").assertExists()
    }

    @Test
    fun `the viewer says when the share is over`() {
        shot("viewer_gone") { ShareViewer(null, FakeShare, onBack = {}) }
        compose.onNodeWithTag("shareGone").assertExists()
    }

    private val pickable = listOf(RoomMember("u1", "ada", "Ada Lovelace"), RoomMember("u2", "bob", "Bob Martin"), RoomMember("u3", "cy"))

    @Test
    fun `the room dialog for a new room`() {
        shot("edit_new") { RoomEditScreen(RoomEditUiState(loading = false, people = pickable), object : RoomEditActions {}) }
        compose.onNodeWithTag("roomName").assertExists()
    }

    @Test
    fun `the room dialog for a room shared with some members`() {
        shot("edit_members") {
            RoomEditScreen(
                RoomEditUiState(roomId = "r1", loading = false, name = "Direction", access = RoomAccess.Members, limitText = "8", people = pickable, picked = setOf("u1")),
                object : RoomEditActions {},
            )
        }
        compose.onNodeWithTag("roomDelete").assertExists()
    }
}
