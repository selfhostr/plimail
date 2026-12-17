package io.selfhostr.plimail.feature.login

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.AppIcon
import io.selfhostr.plimail.core.designsystem.AppIconSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import androidx.compose.foundation.background
import androidx.compose.ui.input.pointer.pointerInput

/**
 * What follows the system splash while the session and the accounts load: the app icon at the centre of the
 * window, as the splash draws it (app/src/main/res/drawable/splash_icon.xml, values-v31/themes.xml), on the same
 * canvas, so nothing moves; a small spinner under it. Takes every touch from the screens it covers.
 */
@Composable
fun StartupScreen(modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Box(
        modifier = modifier.fillMaxSize().background(colors.canvas).pointerInput(Unit) {
            awaitPointerEventScope {
                while (true) awaitPointerEvent().changes.forEach { it.consume() }
            }
        },
    ) {
        AppIcon(Modifier.align(Alignment.Center))
        CircularProgressIndicator(
            modifier = Modifier.align(Alignment.Center).offset(y = AppIconSize / 2 + Space.s12 + 10.dp).size(20.dp),
            color = colors.ink2,
            strokeWidth = 2.dp,
        )
    }
}
