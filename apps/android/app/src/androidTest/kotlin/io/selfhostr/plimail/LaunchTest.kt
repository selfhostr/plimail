package io.selfhostr.plimail

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** On the emulator: a fresh install opens on the sign-in, and the QR entry leads to its stub and back. */
@RunWith(AndroidJUnit4::class)
class LaunchTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun opensOnSignIn() {
        compose.onNodeWithText("Connexion").assertIsDisplayed()
        compose.onNodeWithText("Se connecter").assertIsDisplayed()
        compose.onNodeWithText("Scanner un QR code").performClick()
        compose.onNodeWithText("Retour à la connexion").performClick()
        compose.onNodeWithText("Se connecter").assertIsDisplayed()
    }
}
