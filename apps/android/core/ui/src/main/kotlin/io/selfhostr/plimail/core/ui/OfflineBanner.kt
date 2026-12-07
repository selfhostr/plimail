package io.selfhostr.plimail.core.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space

/**
 * A thin bar at the top of the app while the phone has no network: what is shown is what the phone kept, and
 * nothing can be changed. It takes the status bar's inset; the screen under it starts below.
 */
@Composable
fun OfflineBanner(modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Box(
        modifier
            .fillMaxWidth()
            .background(colors.surface2)
            .statusBarsPadding()
            .padding(horizontal = Space.s8, vertical = Space.s2)
            .semantics { liveRegion = LiveRegionMode.Polite },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            stringResource(R.string.offline_banner),
            color = colors.inkSoft,
            style = TextStyle(fontSize = FontSize.sm, fontWeight = FontWeight.Medium),
        )
    }
}
