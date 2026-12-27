package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.dp
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ProfileEntry
import io.selfhostr.plimail.core.testing.MockServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The Profil screen and the avatar button that opens it from the header of Messagerie: shots, light and dark, then
 * what a tap does, with a real NavHost from the button to Profil and from Profil to Réglages.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ProfileScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val mock = MockServer(token = "plmd_t")

    @After
    fun close() = mock.close()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent {
            PlimailTheme(dark = dark) { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { content() } }
        }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/profile_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/profile_${name}_dark.png")
    }

    private val me = MyProfileState(
        loaded = true,
        username = "noe",
        displayName = "Noé Lauper",
        chatOn = true,
        mine = MyChat(userId = ME, chosen = ChatStatus.Away, effective = ChatStatus.Away, calendarDnd = true, photo = "/api/chat/photos/$ME?v=3"),
    )

    private val list = ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier Lac"), unreadTotal = 4)

    private fun entry(state: MyProfileState, onOpen: () -> Unit = {}) =
        ProfileEntry("Mon profil", onOpen) { size -> MyAvatar(state, size) }

    /** The status dot at every size the app draws an avatar (30 header, 44 list, 48 Profil, 64, 104): whole, over the corner. */
    @Test
    fun statusDotIsWholeAtEverySize() = shot("avatar_sizes") {
        androidx.compose.foundation.layout.Row(
            Modifier.padding(24.dp),
            horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(20.dp),
            verticalAlignment = androidx.compose.ui.Alignment.Bottom,
        ) {
            listOf(30, 44, 64, 104).forEach { ChatAvatar("N", size = it, status = ChatStatus.Online) }
        }
    }

    /** The dots of iOS and the web, in both themes: Absent is amber, never red. */
    @Test
    fun statusColoursAreTheSharedOnes() {
        listOf(false, true).forEach { dark ->
            val colors = if (dark) io.selfhostr.plimail.core.designsystem.DarkColors else io.selfhostr.plimail.core.designsystem.LightColors
            assertEquals(androidx.compose.ui.graphics.Color(0xFF3FB950), ChatStatus.Online.color(colors))
            assertEquals(androidx.compose.ui.graphics.Color(0xFFD29922), ChatStatus.Away.color(colors))
            assertEquals(androidx.compose.ui.graphics.Color(0xFFF85149), ChatStatus.Dnd.color(colors))
            assertEquals(colors.ink3, ChatStatus.Offline.color(colors))
        }
    }

    @Test
    fun profileScreen() = shot("screen") { ProfileScreen(me, "0.1.20", object : ProfileActions {}) }

    @Test
    fun profileScreenWithoutPhoto() = shot("screen_no_photo") {
        ProfileScreen(me.copy(mine = me.mine.copy(photo = null, chosen = null, effective = ChatStatus.Online)), "0.1.20", object : ProfileActions {})
    }

    @Test
    fun profileScreenWithoutChat() = shot("screen_no_chat") {
        ProfileScreen(me.copy(chatOn = false, mine = MyChat(), displayName = null), "0.1.20", object : ProfileActions {})
    }

    @Test
    fun chatHeader() = shot("header_chat") {
        CompositionLocalProvider(LocalProfileEntry provides entry(me)) { ChatListScreen(list, object : ChatListActions {}) }
    }

    @Test
    fun chatHeaderWithoutPhotoShowsTheInitial() = shot("header_chat_initial") {
        CompositionLocalProvider(LocalProfileEntry provides entry(me.copy(mine = me.mine.copy(photo = null)))) {
            ChatListScreen(list, object : ChatListActions {})
        }
    }

    @Test
    fun theAvatarIsInTheHeaderOfMessagerieWithAFullTouchTarget() {
        var opened = 0
        compose.setContent { PlimailTheme { CompositionLocalProvider(LocalProfileEntry provides entry(me) { opened++ }) { ChatListScreen(list, object : ChatListActions {}) } } }
        compose.onNodeWithTag("profileButton").assertIsDisplayed().assertHasClickAction().assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp).performClick()
        assertEquals(1, opened)
    }

    @Test
    fun withoutAnEntryTheHeaderHasNoButton() {
        compose.setContent { PlimailTheme { ChatListScreen(list, object : ChatListActions {}) } }
        compose.onAllNodesWithTagCount("profileButton", 0)
    }

    private fun androidx.compose.ui.test.junit4.ComposeContentTestRule.onAllNodesWithTagCount(tag: String, count: Int) {
        assertEquals(count, onAllNodes(androidx.compose.ui.test.hasTestTag(tag)).fetchSemanticsNodes().size)
    }

    @Test
    fun settingsAndTheVersionAreVisibleWithoutScrollingAndThereIsNoContactsRow() {
        val calls = mutableListOf<String>()
        compose.setContent {
            PlimailTheme {
                ProfileScreen(me, "0.1.20", object : ProfileActions {
                    override fun openSettings() { calls += "settings" }
                    override fun back() { calls += "back" }
                })
            }
        }
        compose.onNodeWithTag("profileSettings").assertIsDisplayed().assertHeightIsAtLeast(56.dp).performClick()
        compose.onNodeWithTag("profileBack").performClick()
        assertEquals(listOf("settings", "back"), calls)
        compose.onNodeWithTag("profileVersion").assertIsDisplayed()
        compose.onAllNodesWithTagCount("profileContacts", 0)
    }

    /** A large font scale (1.5) on a 844 dp phone still shows the whole card, Réglages and the version without a scroll. */
    @Test
    fun everythingIsVisibleWithoutScrollingAtALargeFontScale() {
        compose.setContent {
            val density = androidx.compose.ui.platform.LocalDensity.current
            CompositionLocalProvider(androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(density.density, fontScale = 1.5f)) {
                PlimailTheme { ProfileScreen(me, "0.1.20", object : ProfileActions {}) }
            }
        }
        listOf("profileName", "statusRow", "calendarDnd", "profileSettings", "profileVersion").forEach { compose.onNodeWithTag(it).assertIsDisplayed() }
    }

    @Test
    fun theIdentityIsOneCompactRow() {
        compose.setContent { PlimailTheme { ProfileScreen(me, "0.1.20", object : ProfileActions {}) } }
        val photo = compose.onNodeWithTag("profilePhoto").fetchSemanticsNode().boundsInRoot
        val name = compose.onNodeWithTag("profileName").fetchSemanticsNode().boundsInRoot
        assertTrue("the name is to the right of the photo", name.left >= photo.right - 1f)
        assertTrue("the photo is about 48 dp, not a hero", photo.height <= 56f * 3f)
        compose.onNodeWithTag("profilePhoto").assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
    }

    @Test
    fun theNameIsEditedInPlaceAndSaved() {
        val saved = mutableListOf<String>()
        compose.setContent { PlimailTheme { ProfileScreen(me, "0.1.20", object : ProfileActions { override fun saveName(name: String) { saved += name } }) } }
        compose.onNodeWithTag("profileName").performClick()
        compose.onNodeWithTag("profileNameField").performTextReplacement("Noé Bis")
        compose.onNodeWithTag("profileNameSave").performClick()
        assertEquals(listOf("Noé Bis"), saved)
    }

    @Test
    fun theStatusIsOneRowThatOpensAMenuOfFiveChoices() {
        val calls = mutableListOf<String>()
        var state by mutableStateOf(me)
        compose.setContent {
            PlimailTheme {
                ProfileScreen(state, "0.1.20", object : ProfileActions {
                    override fun setStatus(status: ChatStatus?) { calls += "status:${status?.wire}" }
                    override fun setCalendarDnd(on: Boolean) { calls += "dnd:$on" }
                })
            }
        }
        compose.onNodeWithTag("statusCurrent", useUnmergedTree = true).assertTextEquals("Absent")
        compose.onNodeWithTag("statusRow").performClick()
        listOf("Automatique", "En ligne", "Absent", "Ne pas déranger", "Hors ligne").forEach { compose.onNode(hasText(it) and hasAnyAncestor(isPopup())).assertIsDisplayed() }
        compose.onNode(hasText("Ne pas déranger") and hasAnyAncestor(isPopup())).performClick()
        compose.onNodeWithTag("statusRow").performClick()
        compose.onNode(hasText("Automatique") and hasAnyAncestor(isPopup())).performClick()
        compose.onNodeWithTag("calendarDnd").performClick()
        assertEquals(listOf("status:dnd", "status:null", "dnd:false"), calls)
        state = me.copy(mine = me.mine.copy(chosen = null))
        compose.waitForIdle()
        compose.onNodeWithTag("statusCurrent", useUnmergedTree = true).assertTextEquals("Automatique")
    }

    @Test
    fun thereIsNoCustomStatusAndNoHintText() {
        compose.setContent { PlimailTheme { ProfileScreen(me, "0.1.20", object : ProfileActions {}) } }
        listOf("profileCustomStatus", "extrasEditor", "extrasSave", "status-row-auto", "profileJob").forEach { compose.onAllNodesWithTagCount(it, 0) }
        compose.onAllNodes(hasText("Statut personnalisé", substring = true)).assertCountEquals(0)
        compose.onAllNodes(hasText("Les autres voient", substring = true)).assertCountEquals(0)
        compose.onAllNodes(hasText("Selon que vous utilisez", substring = true)).assertCountEquals(0)
    }

    @Test
    fun withoutAChatTheCardIsTheAvatarAndTheName() {
        compose.setContent { PlimailTheme { ProfileScreen(me.copy(chatOn = false, mine = MyChat()), "0.1.20", object : ProfileActions {}) } }
        compose.onNodeWithTag("profileName").assertIsDisplayed()
        compose.onNodeWithTag("profileNoChat").assertIsDisplayed()
        compose.onAllNodesWithTagCount("statusRow", 0)
        compose.onAllNodesWithTagCount("calendarDnd", 0)
        compose.onAllNodesWithTagCount("profilePhoto", 0)
        compose.onNodeWithTag("profileSettings").assertIsDisplayed()
    }

    @Test
    fun theAvatarOpensProfilAndProfilOpensReglages() {
        val routes = Routes(mock.server)
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, """{"user":{"id":"$ME","username":"noe","displayName":"Noé","avatar":null,"isAdmin":false,"totpEnabled":false,"hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false}}""")
        routes.on("GET /api/chat/presence/settings", 200, """{"status":null,"calendarDnd":true,"effective":{"userId":"$ME","status":"online","source":"auto"}}""")
        val vm = MyProfileViewModel(ChatRepository(mock.api<ChatApi>()), mock.api<AuthApi>(), FakeFiles(), NoMedia)
        compose.setContent {
            PlimailTheme {
                val nav = rememberNavController()
                CompositionLocalProvider(LocalProfileEntry provides ProfileEntry("Mon profil", { nav.navigate("profile") }) { size -> MyProfileAvatar(vm, size) }) {
                    NavHost(nav, startDestination = "tab") {
                        composable("tab") { ChatListScreen(list, object : ChatListActions {}) }
                        composable("profile") {
                            ProfileRoute(vm, "0.1.20", onBack = { nav.popBackStack() }, onOpenSettings = { nav.navigate("settings") })
                        }
                        composable("settings") { androidx.compose.material3.Text("Écran Réglages", Modifier.testTag("settingsScreen")) }
                    }
                }
            }
        }
        compose.onNodeWithTag("profileButton").performClick()
        compose.onNodeWithTag("profileScreen").assertIsDisplayed()
        compose.onNodeWithTag("profileSettings").performClick()
        compose.onNodeWithTag("settingsScreen").assertIsDisplayed()
    }
}

