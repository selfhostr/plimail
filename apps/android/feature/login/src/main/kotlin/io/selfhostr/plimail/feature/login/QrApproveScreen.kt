package io.selfhostr.plimail.feature.login

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.auth.QrError
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import java.time.Duration
import java.time.Instant

/**
 * Flow B, docs/design/mobile/Approve.dc.html: who asks (the parsed browser and system, the address, the place
 * when the server knows it, the account, the time), the warnings, the lock PIN when the user has one, then
 * Approuver / Refuser. The raw User-Agent stays folded, labelled as reported by the device.
 */
@Composable
fun QrApproveScreen(info: ApprovalInfo, state: QrUiState, now: Instant, actions: QrActions) {
    val colors = PlimailTheme.colors
    QrFrame(top = 88.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(28.dp)) {
            Header(QrIcons.Monitor, stringResource(R.string.qr_approve_title), stringResource(R.string.qr_approve_hint))
            Column(
                modifier = Modifier.fillMaxWidth()
                    .border(1.dp, colors.line, RoundedCornerShape(16.dp))
                    .background(colors.surfaceRaised, RoundedCornerShape(16.dp)),
            ) {
                // specs/api/auth.md#approval-screen-data: the address and the place in large text, first.
                Address(info)
                HorizontalDivider(color = colors.line)
                val rows = buildList {
                    add(R.string.qr_approve_browser to browserLine(info))
                    add(R.string.qr_approve_account to info.account)
                    info.requestedAt?.let { add(R.string.qr_approve_requested to ago(it, now)) }
                }
                rows.forEachIndexed { i, (label, value) ->
                    if (i > 0) HorizontalDivider(color = colors.line)
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s7),
                        horizontalArrangement = Arrangement.spacedBy(Space.s8),
                    ) {
                        Text(stringResource(label), style = TextStyle(fontSize = FontSize.base), color = colors.ink2)
                        Text(value, modifier = Modifier.weight(1f), textAlign = TextAlign.End, style = TextStyle(fontSize = FontSize.base), color = colors.ink)
                    }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(Space.s5)) {
                Banner(stringResource(R.string.qr_approve_sent))
                if (!info.sameNetwork) Banner(stringResource(R.string.qr_approve_other_network))
                info.userAgent?.let { Details(it) }
            }
        }
        Column(modifier = Modifier.padding(top = 28.dp), verticalArrangement = Arrangement.spacedBy(Space.s6)) {
            if (info.pinRequired) {
                val focus = LocalFocusManager.current
                PlimailTextField(
                    value = state.pin,
                    onValueChange = actions::onPin,
                    label = stringResource(R.string.qr_approve_pin),
                    error = state.pinError?.let { stringResource(it.message()) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
                    // The keyboard's key never approves (specs/api/auth.md: nothing is approved without a tap on
                    // Approuver); it only closes the keyboard.
                    keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
                    visualTransformation = PasswordVisualTransformation(),
                )
            }
            // Refuser is the default (the spec wins over the mockup): first, and Approuver has no more weight.
            OutlinedButton(
                onClick = actions::deny,
                enabled = !state.busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.button),
                shape = RoundedCornerShape(Radius.button),
                border = BorderStroke(1.dp, colors.lineStrong),
                colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = colors.warningInk),
            ) { Text(stringResource(R.string.qr_deny), style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.Medium)) }
            OutlinedButton(
                onClick = actions::approve,
                enabled = !state.busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = Size.button),
                shape = RoundedCornerShape(Radius.button),
                border = BorderStroke(1.dp, colors.lineStrong),
                colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = colors.ink),
            ) {
                if (state.busy) {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp), color = colors.ink, strokeWidth = 2.dp)
                } else {
                    Text(stringResource(R.string.qr_approve), style = TextStyle(fontSize = FontSize.input, fontWeight = FontWeight.Medium))
                }
            }
            TextButton(
                onClick = actions::notMe,
                enabled = !state.busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
            ) { Text(stringResource(R.string.qr_not_me), style = TextStyle(fontSize = FontSize.md), color = colors.ink2) }
        }
    }
}

/** The requesting address in large text, the approximate place under it. */
@Composable
private fun Address(info: ApprovalInfo) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8, vertical = Space.s8),
        verticalArrangement = Arrangement.spacedBy(Space.s2),
    ) {
        Text(stringResource(R.string.qr_approve_ip), style = TextStyle(fontSize = FontSize.md), color = colors.ink2)
        Text(
            info.ip ?: stringResource(R.string.qr_approve_ip_unknown),
            style = TextStyle(fontSize = 24.sp, lineHeight = 30.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
        )
        Text(
            place(info) ?: stringResource(R.string.qr_approve_place_unknown),
            style = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.Medium),
            color = if (place(info) != null) colors.ink else colors.ink2,
        )
    }
}

@Composable
private fun browserLine(info: ApprovalInfo): String = when {
    info.browser != null && info.os != null -> stringResource(R.string.qr_approve_browser_on, info.browser, info.os)
    else -> info.browser ?: info.os ?: stringResource(R.string.qr_approve_browser_unknown)
}

private fun place(info: ApprovalInfo): String? =
    listOfNotNull(info.city, info.country).filter { it.isNotBlank() }.joinToString(", ").ifEmpty { null }

@Composable
private fun ago(at: Instant, now: Instant): String {
    val seconds = Duration.between(at, now).seconds.coerceAtLeast(0)
    return when {
        seconds < 5 -> stringResource(R.string.qr_approve_now)
        seconds < 60 -> pluralStringResource(R.plurals.qr_approve_seconds, seconds.toInt(), seconds.toInt())
        else -> (seconds / 60).toInt().let { pluralStringResource(R.plurals.qr_approve_minutes, it, it) }
    }
}

/** The advisory banner of the mockup: amber line on a faint amber background. */
@Composable
private fun Banner(text: String) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth()
            .background(colors.advisory.copy(alpha = 0.1f), RoundedCornerShape(Radius.field))
            .padding(horizontal = Space.s7, vertical = Space.s6),
        horizontalArrangement = Arrangement.spacedBy(Space.s5),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(QrIcons.Warning, contentDescription = null, modifier = Modifier.size(18.dp), tint = colors.advisory)
        Text(text, style = TextStyle(fontSize = FontSize.md, lineHeight = 18.sp), color = colors.advisory)
    }
}

/** The raw User-Agent, folded: what the requesting device says about itself, never verified. */
@Composable
private fun Details(userAgent: String) {
    val colors = PlimailTheme.colors
    var open by rememberSaveable { mutableStateOf(false) }
    Column {
        TextButton(onClick = { open = !open }, modifier = Modifier.heightIn(min = 44.dp)) {
            Text(
                (if (open) "▾ " else "▸ ") + stringResource(R.string.qr_approve_details),
                style = TextStyle(fontSize = FontSize.md),
                color = colors.ink2,
            )
        }
        if (open) {
            Column(modifier = Modifier.padding(horizontal = Space.s6), verticalArrangement = Arrangement.spacedBy(Space.s2)) {
                Text(stringResource(R.string.qr_approve_user_agent), style = TextStyle(fontSize = FontSize.sm), color = colors.ink3)
                Text(userAgent, style = TextStyle(fontSize = FontSize.sm), color = colors.ink2)
            }
        }
    }
}

/** Icon, title and line under it, centred, as at the top of Approve.dc.html. */
@Composable
private fun Header(icon: ImageVector, title: String, body: String?, emphasis: String? = null, progress: Boolean = false, warning: Boolean = false) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s7),
    ) {
        Box(modifier = Modifier.size(64.dp).background(colors.surface2, RoundedCornerShape(20.dp)), contentAlignment = Alignment.Center) {
            if (progress) {
                CircularProgressIndicator(modifier = Modifier.size(30.dp), color = colors.ink, strokeWidth = 2.5.dp)
            } else {
                Icon(icon, contentDescription = null, modifier = Modifier.size(30.dp), tint = if (warning) colors.warningInk else colors.ink)
            }
        }
        Text(
            title,
            modifier = Modifier.semantics { heading() },
            textAlign = TextAlign.Center,
            style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
        )
        emphasis?.let {
            Text(it, textAlign = TextAlign.Center, style = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold), color = colors.ink)
        }
        body?.let {
            Text(
                it,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                textAlign = TextAlign.Center,
                style = TextStyle(fontSize = FontSize.lg, lineHeight = 22.sp),
                color = colors.ink2,
            )
        }
    }
}

/** A step without the camera: [Header] at the top, the buttons at the bottom. */
@Composable
internal fun QrMessage(
    icon: ImageVector,
    title: String,
    body: String? = null,
    emphasis: String? = null,
    progress: Boolean = false,
    warning: Boolean = false,
    buttons: @Composable ColumnScope.() -> Unit,
) {
    QrFrame(top = 88.dp) {
        Header(icon, title, body, emphasis, progress, warning)
        Column(modifier = Modifier.padding(top = 28.dp), verticalArrangement = Arrangement.spacedBy(Space.s6), content = buttons)
    }
}

/** Full height, 24 on the sides, scrollable; the first child at the top, the last at the bottom. */
@Composable
private fun QrFrame(top: androidx.compose.ui.unit.Dp, content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier = Modifier.fillMaxSize(), color = PlimailTheme.colors.canvas) {
        androidx.compose.foundation.layout.BoxWithConstraints(modifier = Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            val viewport = maxHeight
            Box(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
                Column(
                    modifier = Modifier.widthIn(max = 440.dp).fillMaxWidth().heightIn(min = viewport)
                        .padding(start = Space.s12, end = Space.s12, top = top - 32.dp, bottom = 40.dp),
                    verticalArrangement = Arrangement.SpaceBetween,
                ) {
                    content()
                }
            }
        }
    }
}

internal fun QrError.message(): Int = when (this) {
    QrError.Expired -> R.string.qr_error_expired
    QrError.Denied -> R.string.qr_error_denied
    QrError.AlreadyDecided -> R.string.qr_error_already_decided
    QrError.OtherServer -> R.string.qr_error_other_server
    QrError.MfaRequired -> R.string.qr_error_mfa
    QrError.PinRequired -> R.string.qr_error_pin_required
    QrError.WrongPin -> R.string.qr_error_wrong_pin
    QrError.TooManyAttempts -> R.string.qr_error_too_many
    QrError.ReauthRequired -> R.string.qr_error_reauth
    QrError.Locked -> R.string.qr_error_locked
    QrError.SignedOut -> R.string.qr_error_signed_out
    QrError.TooManyDevices -> R.string.error_too_many_devices
    QrError.NotPlimail -> R.string.error_not_plimail
    QrError.Unreachable -> R.string.error_unreachable
    QrError.Server -> R.string.error_server
}

/** The icons of Scan.dc.html and Approve.dc.html that the design system does not have. */
internal object QrIcons {
    val Torch: ImageVector by lazy { icon("Torch", "M8 3h8l-1 6H9zM9 9h6v12H9zM12 13v3", 2f) }
    val Monitor: ImageVector by lazy { icon("Monitor", "M3 5h18v11H3zM8 20h8M12 16v4", 1.8f) }
    val Phone: ImageVector by lazy { icon("Phone", "M7 3h10v18H7zM11 18h2", 1.8f) }
    val Warning: ImageVector by lazy { icon("Warning", "M12 3 2 20h20zM12 10v4M12 17v.5", 2f) }

    private fun icon(name: String, d: String, stroke: Float) =
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
            addPath(
                pathData = addPathNodes(d),
                fill = null,
                stroke = SolidColor(androidx.compose.ui.graphics.Color.Black),
                strokeLineWidth = stroke,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }.build()
}
