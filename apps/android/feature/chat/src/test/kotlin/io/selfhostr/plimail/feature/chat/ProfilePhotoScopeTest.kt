package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ProfileButton
import io.selfhostr.plimail.core.designsystem.ProfileEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The chat photo belongs to Messagerie: the other tabs (Courrier, Agenda) draw the initial, and Profil opened from them
 * does too, with no action on the photo. The status dot stays everywhere. A photo shows when the media asks for its path.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ProfilePhotoScopeTest {
    @get:Rule
    val compose = createComposeRule()

    private val photo = "/api/chat/photos/me?v=3"
    private val me = MyProfileState(
        username = "noe",
        displayName = "Noé Lauper",
        chatOn = true,
        mine = MyChat(userId = "me", chosen = ChatStatus.Away, effective = ChatStatus.Away, photo = photo),
    )
    private val asked = mutableListOf<String>()
    private val media = object : ChatMedia by ChatScreenshotTest.FakeMedia {
        override suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture? {
            asked += path
            return ChatScreenshotTest.FakeMedia.picture(path, maxPx, animate)
        }
    }

    private fun entry() = ProfileEntry("Mon profil", {}) { size -> MyAvatar(me, size) }

    private fun show(content: @Composable () -> Unit) {
        compose.setContent { PlimailTheme { CompositionLocalProvider(LocalChatMedia provides media) { content() } } }
        compose.waitForIdle()
    }

    private fun photoShown() = photo in asked

    @Test
    fun theMessagerieHeaderShowsThePhoto() {
        show { CompositionLocalProvider(LocalProfileEntry provides entry()) { ChatListScreen(ChatListUiState(loading = false), object : ChatListActions {}) } }
        assertTrue(photoShown())
    }

    @Test
    fun theHeaderOfAnotherTabShowsTheInitialAndKeepsTheStatusDot() {
        // Courrier and Agenda draw ProfileButton() with no argument.
        show { CompositionLocalProvider(LocalProfileEntry provides entry()) { ProfileButton() } }
        assertFalse(photoShown())
        compose.onNodeWithTag("status-away", useUnmergedTree = true).assertExists()
    }

    @Test
    fun profilOpenedFromMessagerieShowsAndChangesThePhoto() {
        show { ProfileScreen(me, "0.1.24", object : ProfileActions {}, chatPhoto = true) }
        assertTrue(photoShown())
        compose.onNodeWithTag("profilePhoto").assertExists()
    }

    @Test
    fun profilOpenedFromAnotherTabShowsTheInitialWithoutPhotoActions() {
        show { ProfileScreen(me, "0.1.24", object : ProfileActions {}, chatPhoto = false) }
        assertFalse(photoShown())
        assertEquals(0, compose.onAllNodes(hasTestTag("profilePhoto")).fetchSemanticsNodes().size)
        compose.onNodeWithTag("statusRow").assertExists()
        compose.onNodeWithTag("profileSettings").assertExists()
        compose.onNodeWithTag("profileContacts").assertDoesNotExist()
    }
}
