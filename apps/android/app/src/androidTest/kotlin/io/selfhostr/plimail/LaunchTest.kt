package io.selfhostr.plimail

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** On the emulator: a fresh install opens on the sign-in, and the QR entry leads to the scan and back. */
@RunWith(AndroidJUnit4::class)
class LaunchTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    /** The scan asks for the camera when it opens: granted here, or the system dialog hides the app. */
    @Before
    fun grantCamera() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.uiAutomation.grantRuntimePermission(instrumentation.targetContext.packageName, android.Manifest.permission.CAMERA)
    }

    @Test
    fun opensOnSignIn() {
        compose.onNodeWithText("Connectez-vous à votre serveur Plimail.").assertIsDisplayed()
        compose.onNodeWithText("Scanner le QR code").performClick()
        compose.onNodeWithContentDescription("Fermer").performClick()
        compose.onNodeWithText("Se connecter avec mes identifiants").assertIsDisplayed()
    }
}
