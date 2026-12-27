package io.selfhostr.plimail.feature.lock

import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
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
 * The lock arriving over Réglages with a dialog, a menu and a bottom sheet open (the iOS hole: they stayed above
 * the lock, readable and clickable). Dialogs, menus and sheets are windows of their own: the compose test rule
 * searches every window, so "no node" means nothing of the app is drawn, touchable or read by TalkBack.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class LockGateTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private var locked by mutableStateOf(false)
    private var typed = ""
    private var lockedBack = 0
    private var appBack = 0
    private var rowTaps = 0
    private var dialogTaps = 0

    private val appTexts = listOf("Réglages", "Verrouillage", "Supprimer le compte ?", "Supprimer", "Marquer comme lu", "Déplacer vers")

    @OptIn(ExperimentalMaterial3Api::class)
    private fun setUp() {
        compose.setContent {
            PlimailTheme {
                LockGate(
                    locked = locked,
                    onLockedBack = { lockedBack++ },
                    lock = {
                        LockScreen(
                            LockUiState(initial = "N", pinLength = 4, entered = typed.length),
                            object : LockActions {
                                override fun digit(d: Int) {
                                    typed += d
                                    // The right PIN at its last digit unlocks by itself.
                                    if (typed == "1234") locked = false
                                }
                            },
                        )
                    },
                ) {
                    // A pushed Réglages page, its back handler, a dialog, a menu and a sheet, all open.
                    var counter by rememberSaveable { mutableIntStateOf(0) }
                    var dialog by rememberSaveable { mutableStateOf(true) }
                    BackHandler { appBack++ }
                    Column {
                        Text("Réglages")
                        Text("Verrouillage", Modifier.clickable { rowTaps++; counter++ })
                        Text("count $counter")
                        Box {
                            DropdownMenu(expanded = true, onDismissRequest = {}) {
                                DropdownMenuItem(text = { Text("Marquer comme lu") }, onClick = { rowTaps++ })
                            }
                        }
                    }
                    if (dialog) {
                        AlertDialog(
                            onDismissRequest = { dialog = false },
                            title = { Text("Supprimer le compte ?") },
                            confirmButton = { TextButton(onClick = { dialogTaps++ }) { Text("Supprimer") } },
                        )
                    }
                    ModalBottomSheet(onDismissRequest = {}) { Text("Déplacer vers") }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun `the lock replaces the open page, dialog, menu and sheet, then gives them back`() {
        setUp()
        compose.onNodeWithText("Verrouillage").performClick()
        compose.onNodeWithText("count 1").assertIsDisplayed()
        for (t in appTexts) compose.onAllNodesWithText(t).assertCountEquals(1)

        locked = true
        compose.waitForIdle()
        compose.onNodeWithText("Plimail est verrouillé").assertIsDisplayed()
        // Nothing of the app in any window: not drawn, not clickable, not in the semantics tree.
        for (t in appTexts + "count 1") compose.onAllNodesWithText(t, useUnmergedTree = true).assertCountEquals(0)
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/lock_over_settings_dialog.png")

        // Retour never goes past the lock, nor reaches the page's own back handler.
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        assertEquals(1, lockedBack)
        assertEquals(0, appBack)
        assertTrue(locked)
        assertFalse(compose.activity.isFinishing)

        // The PIN keys take the taps, and the right PIN unlocks with no button.
        for (d in listOf("1", "2", "3")) compose.onNodeWithText(d).assertHasClickAction().performClick()
        assertTrue(locked)
        compose.onNodeWithText("4").performClick()
        compose.waitForIdle()
        assertFalse(locked)
        assertEquals(1, rowTaps)
        assertEquals(0, dialogTaps)

        // Back to where it was: the page's saved state, the dialog still open.
        compose.onNodeWithText("count 1").assertIsDisplayed()
        compose.onNodeWithText("Supprimer le compte ?").assertIsDisplayed()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        assertEquals(1, appBack)
    }
}
