package io.selfhostr.plimail.feature.login

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.Space

/**
 * The QR scan of docs/design/mobile/Scan.dc.html, without the camera yet: flow A of #49 (the web shows a
 * pairing code, the phone exchanges it for a device token, contract in #428) comes in its own PR.
 */
@Composable
fun QrScanScreen(onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvasDeep) {
        Column(modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(start = Space.s8, end = Space.s8, top = Space.s8, bottom = 40.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                RoundIconButton(PlimailIcons.Close, stringResource(R.string.qr_close), onClick = onBack)
                Text(
                    stringResource(R.string.qr_title),
                    modifier = Modifier.weight(1f).semantics { heading() },
                    textAlign = TextAlign.Center,
                    style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
                Spacer(Modifier.size(44.dp))
            }
            Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                Viewfinder()
            }
            Column(verticalArrangement = Arrangement.spacedBy(Space.s6), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(stringResource(R.string.qr_aim), style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.Medium), color = colors.ink)
                FootNote(stringResource(R.string.qr_where), center = true)
                FootNote(stringResource(R.string.qr_soon), center = true)
            }
        }
    }
}

/** The 264 dp frame with its four corners and the scan line; the camera preview will sit inside. */
@Composable
private fun Viewfinder() {
    val colors = PlimailTheme.colors
    Box(modifier = Modifier.size(264.dp).background(colors.surfaceRaised, RoundedCornerShape(28.dp))) {
        Canvas(Modifier.fillMaxSize()) {
            val w = 4.dp.toPx()
            val r = 28.dp.toPx()
            val arm = 48.dp.toPx()
            val inset = w / 2
            val stroke = Stroke(width = w, cap = StrokeCap.Butt)
            // Each corner: a quarter of a rounded square, clipped to `arm`.
            listOf(Offset(0f, 0f), Offset(size.width - arm, 0f), Offset(0f, size.height - arm), Offset(size.width - arm, size.height - arm))
                .forEach { origin ->
                    clipRect(origin.x, origin.y, origin.x + arm, origin.y + arm) {
                        drawRoundRect(colors.ink, Offset(inset, inset), Size(size.width - w, size.height - w), CornerRadius(r - inset), style = stroke)
                    }
                }
            drawLine(colors.info, Offset(24.dp.toPx(), 130.dp.toPx()), Offset(size.width - 24.dp.toPx(), 130.dp.toPx()), 2.dp.toPx(), StrokeCap.Round)
        }
    }
}
