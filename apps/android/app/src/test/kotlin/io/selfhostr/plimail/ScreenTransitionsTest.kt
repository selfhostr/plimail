package io.selfhostr.plimail

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.DarkColors
import io.selfhostr.plimail.core.designsystem.LightColors
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/**
 * The screen transitions in dark, frame by frame (the test clock stepped by hand): mail to mail, the
 * settings pushed and popped. The window under the NavHost is light, as when the system is light and
 * Réglages > Apparence is Sombre. "before" is Navigation's default (both screens fading for 700 ms over the
 * window), "after" is [ScreenTransitions] over the app's canvas. Frames in build/outputs/roborazzi.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi", application = Application::class)
class ScreenTransitionsTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private lateinit var nav: NavHostController

    private fun host(fixed: Boolean, window: Color = LightColors.canvas) {
        compose.setContent {
            PlimailTheme(dark = true) {
                Box(Modifier.fillMaxSize().background(window)) {
                    nav = rememberNavController()
                    val routes: androidx.navigation.NavGraphBuilder.() -> Unit = {
                        composable("a") { FakeScreen("Boîte de réception", "Facture de décembre", "Léa Martin") }
                        composable("b") { FakeScreen("Boîte de réception", "Réunion de lundi", "Noé Favre") }
                        composable("settings") { FakeScreen("Réglages", "Apparence", "Sombre") }
                    }
                    if (fixed) {
                        NavHost(
                            nav,
                            startDestination = "a",
                            modifier = Modifier.fillMaxSize().background(PlimailTheme.colors.canvas),
                            enterTransition = { ScreenTransitions.enter },
                            exitTransition = { ScreenTransitions.exit },
                            popEnterTransition = { ScreenTransitions.popEnter },
                            popExitTransition = { ScreenTransitions.popExit },
                            builder = routes,
                        )
                    } else {
                        NavHost(nav, startDestination = "a", builder = routes)
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    /** Runs [action], then captures the frames at 0, 25, 50, 75 and 100 % of [duration]; returns the frame at 50 %. */
    private fun frames(name: String, duration: Int, action: () -> Unit): Int {
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread(action)
        // The transition starts on the next frame.
        compose.mainClock.advanceTimeByFrame()
        var mid = 0
        var at = 0
        for (pct in listOf(0, 25, 50, 75, 100)) {
            val target = duration * pct / 100
            if (target > at) compose.mainClock.advanceTimeBy((target - at).toLong())
            at = target
            compose.onRoot().captureRoboImage("build/outputs/roborazzi/transition_${name}_${pct.toString().padStart(3, '0')}.png")
            if (pct == 50) mid = backgroundPixel()
        }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        return mid
    }

    /** A pixel of the empty canvas under the screens' content, low on the screen (drawn as is: the clock is paused). */
    private fun backgroundPixel(): Int {
        var pixel = 0
        compose.runOnUiThread {
            val view = compose.activity.window.decorView
            val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(Canvas(bitmap))
            pixel = bitmap.getPixel(bitmap.width / 2, bitmap.height * 7 / 8)
        }
        return pixel
    }

    private fun distanceToCanvas(pixel: Int): Int {
        val canvas = DarkColors.canvas.toArgb()
        return listOf(16, 8, 0).maxOf { abs((pixel shr it and 0xFF) - (canvas shr it and 0xFF)) }
    }

    private fun scenario(fixed: Boolean) {
        val tag = if (fixed) "after" else "before"
        val duration = if (fixed) ScreenTransitions.DURATION_MS else 700
        host(fixed)
        val mids = listOf(
            frames("${tag}_mail_to_mail", duration) { nav.navigate("b") },
            frames("${tag}_open_settings", duration) { nav.navigate("settings") },
            frames("${tag}_back", duration) { nav.popBackStack() },
        )
        mids.forEach { mid ->
            val off = distanceToCanvas(mid)
            if (fixed) {
                assertTrue("halfway the background is the dark canvas (off by $off)", off <= 2)
            } else {
                assertTrue("Navigation's default lets the light window through (off by $off)", off > 40)
            }
        }
    }

    @Test
    fun before() = scenario(fixed = false)

    @Test
    fun after() = scenario(fixed = true)
}

@Composable
private fun FakeScreen(title: String, subject: String, from: String) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.padding(16.dp)) {
            Text(title, color = colors.ink, fontSize = 28.sp)
            Spacer(Modifier.height(16.dp))
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(colors.surfaceRaised).padding(16.dp)) {
                Text(from, color = colors.ink, fontSize = 17.sp)
                Text(subject, color = colors.ink2, fontSize = 15.sp)
            }
            Spacer(Modifier.height(12.dp))
            repeat(4) {
                Text("Ligne $it de $subject", color = colors.ink2, fontSize = 15.sp, modifier = Modifier.padding(vertical = 6.dp))
            }
        }
    }
}
