package io.selfhostr.plimail.feature.login

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.auth.QrError
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/** JVM screenshots of the QR scan and of flows A and B, light and dark (the mobile mockups/Scan, Approve). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class QrScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private val requestedAt = Instant.parse("2026-12-04T10:00:00Z")
    private val info = ApprovalInfo(
        browser = "Chrome 142",
        os = "Linux",
        ip = "203.0.113.7",
        city = null,
        country = null,
        userAgent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
        sameNetwork = true,
        account = "noe",
        requestedAt = requestedAt,
        pinRequired = false,
    )

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/qr_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/qr_${name}_dark.png")
    }

    /** Stands for the camera preview, which Robolectric has not. */
    private val fakeCamera: @Composable () -> Unit = { Box(Modifier.fillMaxSize().background(Color(0xFF2A2F36))) }

    @Test
    fun scan() = shot("scan") { QrScanScreen(CameraAccess.Granted, null, torch = false, actions = object : QrActions {}, camera = fakeCamera) }

    @Test
    fun scanSignedIn() = shot("scan_signed_in") {
        QrScanScreen(CameraAccess.Granted, null, torch = false, actions = object : QrActions {}, signedIn = true, camera = fakeCamera)
    }

    @Test
    fun scanNotPlimail() = shot("scan_not_plimail") {
        QrScanScreen(CameraAccess.Granted, ScanError.NotPlimail, torch = false, actions = object : QrActions {}, camera = fakeCamera)
    }

    @Test
    fun scanDenied() = shot("scan_denied") { QrScanScreen(CameraAccess.Denied, null, torch = false, actions = object : QrActions {}) }

    @Test
    fun pairConfirm() = shot("pair_confirm") { QrResultScreen(QrUiState(step = QrStep.PairConfirm("https://mail.exemple.ch")), object : QrActions {}) }

    @Test
    fun pairWaiting() = shot("pair_waiting") {
        QrResultScreen(QrUiState(step = QrStep.PairWaiting("https://mail.exemple.ch", "Google Pixel 8")), object : QrActions {})
    }

    @Test
    fun approve() = shot("approve") {
        QrApproveScreen(info, QrUiState(step = QrStep.Approve("id", info)), requestedAt.plusSeconds(12), object : QrActions {})
    }

    @Test
    fun approvePinOtherNetwork() {
        val other = info.copy(sameNetwork = false, pinRequired = true, city = "Lausanne", country = "Suisse")
        shot("approve_pin") {
            QrApproveScreen(
                other,
                QrUiState(step = QrStep.Approve("id", other), pin = "12", pinError = QrError.WrongPin),
                requestedAt.plusSeconds(95),
                object : QrActions {},
            )
        }
    }

    @Test
    fun `the keyboard key of the PIN never approves, Refuser comes first`() {
        val other = info.copy(pinRequired = true)
        var approved = 0
        var denied = 0
        val actions = object : QrActions {
            override fun approve() { approved++ }
            override fun deny() { denied++ }
        }
        compose.setContent {
            PlimailTheme { QrApproveScreen(other, QrUiState(step = QrStep.Approve("id", other), pin = "1234"), requestedAt, actions) }
        }
        compose.onNode(hasSetTextAction()).performImeAction()
        compose.waitForIdle()
        assertEquals(0, approved)
        val deny = compose.onNodeWithText("Refuser").fetchSemanticsNode().boundsInRoot.top
        val approve = compose.onNodeWithText("Approuver").fetchSemanticsNode().boundsInRoot.top
        assertTrue(deny < approve)
        compose.onNodeWithText("Approuver").performClick()
        assertEquals(1, approved)
        assertEquals(0, denied)
    }

    @Test
    fun approveDetails() {
        var dark by mutableStateOf(false)
        compose.setContent {
            PlimailTheme(dark = dark) { QrApproveScreen(info, QrUiState(step = QrStep.Approve("id", info)), requestedAt.plusSeconds(3), object : QrActions {}) }
        }
        compose.onNodeWithText("Détails", substring = true).performClick()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/qr_approve_details_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/qr_approve_details_dark.png")
    }

    @Test
    fun approved() = shot("approved") { QrResultScreen(QrUiState(step = QrStep.Approved), object : QrActions {}) }

    @Test
    fun failed() = shot("failed") { QrResultScreen(QrUiState(step = QrStep.Failed(QrError.Expired)), object : QrActions {}) }
}
