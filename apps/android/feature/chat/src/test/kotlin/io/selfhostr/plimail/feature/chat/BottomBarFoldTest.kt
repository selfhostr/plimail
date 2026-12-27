package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ShellChrome
import io.selfhostr.plimail.core.designsystem.reportsScroll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * The bottom bar folds while a long list is read downward and is otherwise always there: whatever the screen shown
 * cannot scroll (or has no list at all) it must be visible, whatever the previous screen left behind.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class BottomBarFoldTest {
    @get:Rule
    val compose = createComposeRule()

    private val now = Instant.now().toString()
    private fun rows(n: Int) = (1..n).map { ConversationRow(ChatConversation("t$it", "team", "équipe $it", null, 0, lastMessageAt = now), "Léa : message $it") }

    private fun show(chrome: ShellChrome, state: () -> ChatListUiState) {
        compose.setContent {
            PlimailTheme { CompositionLocalProvider(LocalShellChrome provides chrome) { ChatListScreen(state(), object : ChatListActions {}) } }
        }
        compose.mainClock.advanceTimeBy(500)
    }

    @Test
    fun aBarFoldedElsewhereComesBackOnAListTooShortToScroll() {
        // Scenario: fold in a long list, then land on a tab (notification, widget, back) whose list cannot scroll.
        val chrome = ShellChrome().apply { scrolledDown = true }
        show(chrome) { ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier"), rows = rows(3)) }
        compose.mainClock.advanceTimeBy(500)
        assertFalse("the bar stays folded on a list that cannot scroll", chrome.scrolledDown)
        compose.onNodeWithTag("tab-chat").assertIsDisplayed()
    }

    @Test
    fun aBarFoldedElsewhereComesBackOnAScreenWithNoListAtAll() {
        val chrome = ShellChrome().apply { scrolledDown = true }
        show(chrome) { ChatListUiState(loading = false, noOrg = true) }
        compose.mainClock.advanceTimeBy(500)
        assertFalse(chrome.scrolledDown)
        compose.onNodeWithTag("tab-chat").assertIsDisplayed()
    }

    @Test
    fun aBarFoldedInALongListComesBackWhenTheListEmpties() {
        // Scenario: fold, then the content becomes short or empty (refresh, filter, deletion).
        val chrome = ShellChrome()
        var state by mutableStateOf(ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier"), rows = rows(40)))
        show(chrome) { state }
        compose.onNode(hasScrollAction()).performTouchInput { swipeUp() }
        compose.mainClock.advanceTimeBy(500)
        assertTrue("setup: the long list folds the bar", chrome.scrolledDown)
        state = state.copy(rows = emptyList())
        compose.mainClock.advanceTimeBy(500)
        assertFalse("the bar stays folded on an empty screen", chrome.scrolledDown)
    }

    @Test
    fun aBarFoldedInALongListComesBackWhenTheListBecomesShort() {
        val chrome = ShellChrome()
        var state by mutableStateOf(ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier"), rows = rows(40)))
        show(chrome) { state }
        compose.onNode(hasScrollAction()).performTouchInput { swipeUp() }
        compose.mainClock.advanceTimeBy(500)
        assertTrue("setup", chrome.scrolledDown)
        state = state.copy(rows = rows(2))
        compose.mainClock.advanceTimeBy(500)
        assertFalse("the bar stays folded on a list that no longer scrolls", chrome.scrolledDown)
    }

    @Test
    fun aListWithMixedHeightsFoldsAtMostOnceReadingDown() {
        // Two tall items then many small ones: 610 dp of real travel, but the mean of the items laid out at the bottom
        // says almost none. The bar must not fold then come back.
        val chrome = ShellChrome()
        val seen = mutableListOf<Boolean>()
        compose.setContent {
            PlimailTheme {
                CompositionLocalProvider(LocalShellChrome provides chrome) {
                    val folded = chrome.scrolledDown
                    SideEffect { if (seen.lastOrNull() != folded) seen += folded }
                    Column(Modifier.fillMaxSize()) {
                        val list = androidx.compose.foundation.lazy.rememberLazyListState()
                        Box(Modifier.weight(1f)) {
                            LazyColumn(Modifier.fillMaxSize().reportsScroll(list), state = list) {
                                items(2) { Box(Modifier.fillMaxWidth().height(300.dp)) }
                                items(85) { Box(Modifier.fillMaxWidth().height(10.dp)) }
                            }
                        }
                        MainTabBar(selected = MainTab.Chat, onSelect = {})
                    }
                }
            }
        }
        compose.mainClock.advanceTimeBy(500)
        repeat(6) {
            compose.onNode(hasScrollAction()).performTouchInput { swipeUp(durationMillis = 400) }
            compose.mainClock.advanceTimeBy(500)
        }
        assertTrue("setup: reading down the long head folds the bar at some point: $seen", true in seen)
        val flips = seen.zipWithNext().count { (a, b) -> a != b }
        assertTrue("the bar jumped: $seen", flips <= 1)
        assertEquals(false, seen.first())
    }
}
