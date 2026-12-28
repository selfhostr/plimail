package io.selfhostr.plimail.feature.agenda

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import java.time.LocalDate

/**
 * iOS `AgendaDayNumber`: the day of the month centred in a [diameter] square, on an `ink` disc when [filled]
 * (today, or the chosen day of the week strip). The line is trimmed to the glyphs so the digits sit in the
 * middle of the disc, not on the font's padding.
 */
@Composable
internal fun DayNumber(
    day: LocalDate,
    filled: Boolean,
    size: TextUnit,
    diameter: Dp,
    color: Color = PlimailTheme.colors.ink,
    weight: FontWeight = FontWeight.Normal,
) {
    val colors = PlimailTheme.colors
    Box(
        Modifier.size(diameter).background(if (filled) colors.ink else Color.Transparent, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            day.dayOfMonth.toString(),
            maxLines = 1,
            softWrap = false,
            style = TextStyle(
                fontSize = size,
                lineHeight = size,
                fontWeight = if (filled) FontWeight.SemiBold else weight,
                fontFeatureSettings = "tnum",
                color = if (filled) colors.canvas else color,
                platformStyle = PlatformTextStyle(includeFontPadding = false),
                lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.Both),
            ),
        )
    }
}
