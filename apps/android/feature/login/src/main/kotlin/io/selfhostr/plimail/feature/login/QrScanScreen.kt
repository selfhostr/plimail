package io.selfhostr.plimail.feature.login

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.auth.QrError
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space
import kotlinx.coroutines.delay
import java.time.Instant

/** Camera access for the scan: asked when the screen opens. */
enum class CameraAccess { Asking, Granted, Denied, Unavailable }

/** What the QR screens can do; the ViewModel in the app, no-ops in screenshot tests. */
interface QrActions {
    fun close() {}
    fun toggleTorch() {}
    fun allowCamera() {}
    fun confirmPair() {}
    fun scanAgain() {}
    fun retry() {}
    fun onPin(value: String) {}
    fun approve() {}
    fun deny() {}
    fun notMe() {}
}

/**
 * The QR code entry, signed in or not: flow A pairs this phone with a code shown by a signed-in browser, flow B
 * approves a browser that shows a sign-in code (specs/api/auth.md#qr-sign-in). The payload says which.
 */
@Composable
fun QrRoute(onClose: () -> Unit, onOpenSessions: () -> Unit = {}, viewModel: QrViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.openSessions) {
        if (state.openSessions) {
            viewModel.sessionsOpened()
            onOpenSessions()
        }
    }
    val context = LocalContext.current
    val hasCamera = remember { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) }
    fun granted() = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
    var access by remember { mutableStateOf(if (!hasCamera) CameraAccess.Unavailable else if (granted()) CameraAccess.Granted else CameraAccess.Asking) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        access = if (ok) CameraAccess.Granted else CameraAccess.Denied
    }
    LaunchedEffect(Unit) { if (access == CameraAccess.Asking) launcher.launch(Manifest.permission.CAMERA) }
    // Back from the system settings with the permission given.
    LifecycleResumeEffect(Unit) {
        if (access == CameraAccess.Denied && granted()) access = CameraAccess.Granted
        onPauseOrDispose {}
    }

    val actions = object : QrActions {
        override fun close() = onClose()
        override fun toggleTorch() = viewModel.toggleTorch()
        override fun allowCamera() {
            val activity = context.findActivity()
            if (activity != null && activity.shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) {
                launcher.launch(Manifest.permission.CAMERA)
            } else {
                // Refused for good: only the system settings can give it now.
                context.startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }
        }
        override fun confirmPair() = viewModel.confirmPair()
        override fun scanAgain() = viewModel.scanAgain()
        override fun retry() = viewModel.retry()
        override fun onPin(value: String) = viewModel.onPin(value)
        override fun approve() = viewModel.approve()
        override fun deny() = viewModel.deny()
        override fun notMe() = viewModel.notMe()
    }

    when (val step = state.step) {
        QrStep.Scanning -> QrScanScreen(
            access = access,
            scanError = state.scanError,
            torch = state.torch,
            actions = actions,
            signedIn = state.signedIn,
            camera = {
                QrCamera(
                    torch = state.torch,
                    onCode = viewModel::onScanned,
                    onUnavailable = { access = CameraAccess.Unavailable },
                    modifier = Modifier.fillMaxSize(),
                )
            },
        )
        is QrStep.Approve -> {
            val now by produceState(Instant.now()) {
                while (true) {
                    delay(1_000)
                    value = Instant.now()
                }
            }
            QrApproveScreen(step.info, state, now, actions)
        }
        else -> QrResultScreen(state, actions)
    }
}

private fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/** the mobile mockup Scan: the camera in the 264 dp viewfinder, the torch, the line under it. */
@Composable
fun QrScanScreen(
    access: CameraAccess,
    scanError: ScanError?,
    torch: Boolean,
    actions: QrActions,
    signedIn: Boolean = false,
    camera: @Composable () -> Unit = {},
) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvasDeep) {
        Column(modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(start = Space.s8, end = Space.s8, top = Space.s8, bottom = 40.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                RoundIconButton(PlimailIcons.Close, stringResource(R.string.qr_close), onClick = actions::close)
                Text(
                    stringResource(R.string.qr_title),
                    modifier = Modifier.weight(1f).semantics { heading() },
                    textAlign = TextAlign.Center,
                    style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
                if (access == CameraAccess.Granted) {
                    RoundIconButton(
                        QrIcons.Torch,
                        stringResource(if (torch) R.string.qr_torch_off else R.string.qr_torch_on),
                        onClick = actions::toggleTorch,
                    )
                } else {
                    Spacer(Modifier.size(44.dp))
                }
            }
            Column(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(Space.s8, Alignment.CenterVertically),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Viewfinder(access, actions, camera)
                // Where the code is shown, right under the frame: the devices page to pair this phone, the sign-in
                // page of the computer to approve a browser.
                FootNote(
                    stringResource(if (signedIn) R.string.qr_where else R.string.login_qr_where),
                    modifier = Modifier.padding(horizontal = Space.s8),
                    center = true,
                )
            }
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = Space.s8),
                verticalArrangement = Arrangement.spacedBy(Space.s3),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (scanError != null) {
                    Text(
                        stringResource(scanError.message()),
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                        textAlign = TextAlign.Center,
                        style = TextStyle(fontSize = FontSize.base),
                        color = colors.warningInk,
                    )
                    Spacer(Modifier.height(Space.s4))
                }
                Text(
                    stringResource(R.string.qr_aim),
                    textAlign = TextAlign.Center,
                    style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
            }
        }
    }
}

/** The 264 dp frame with its four corners and the scan line, the camera preview inside. */
@Composable
private fun Viewfinder(access: CameraAccess, actions: QrActions, camera: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(28.dp)
    Box(modifier = Modifier.size(264.dp).clip(shape).background(colors.surfaceRaised, shape), contentAlignment = Alignment.Center) {
        when (access) {
            CameraAccess.Granted -> camera()
            CameraAccess.Asking -> Unit
            CameraAccess.Denied -> Column(
                modifier = Modifier.padding(Space.s12),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(Space.s6),
            ) {
                FootNote(stringResource(R.string.qr_camera_denied), center = true)
                TextButton(onClick = actions::allowCamera) {
                    Text(stringResource(R.string.qr_camera_allow), style = TextStyle(fontSize = FontSize.base, fontWeight = FontWeight.Medium), color = colors.info)
                }
            }
            CameraAccess.Unavailable -> FootNote(stringResource(R.string.qr_camera_unavailable), modifier = Modifier.padding(Space.s12), center = true)
        }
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
            if (access == CameraAccess.Granted) {
                drawLine(colors.info, Offset(24.dp.toPx(), 130.dp.toPx()), Offset(size.width - 24.dp.toPx(), 130.dp.toPx()), 2.dp.toPx(), StrokeCap.Round)
            }
        }
    }
}

private fun ScanError.message(): Int = when (this) {
    ScanError.NotPlimail -> R.string.qr_scan_not_plimail
    ScanError.NeedsSignIn -> R.string.qr_scan_needs_sign_in
    ScanError.AlreadySignedIn -> R.string.qr_scan_already_signed_in
}

/** The steps around the camera: confirm the server (A), wait for the computer (A), results and errors. */
@Composable
fun QrResultScreen(state: QrUiState, actions: QrActions) {
    when (val step = state.step) {
        is QrStep.PairConfirm -> QrMessage(
            icon = QrIcons.Phone,
            title = stringResource(R.string.qr_pair_title),
            emphasis = step.server,
            body = stringResource(R.string.qr_pair_body),
        ) {
            PrimaryButton(stringResource(R.string.qr_pair_continue), onClick = actions::confirmPair, loading = state.busy)
            SecondaryButton(stringResource(R.string.qr_cancel), onClick = actions::scanAgain, enabled = !state.busy)
        }
        is QrStep.PairWaiting -> QrMessage(
            icon = QrIcons.Monitor,
            title = stringResource(R.string.qr_wait_title),
            emphasis = step.server,
            body = stringResource(R.string.qr_wait_body, step.deviceName),
            progress = true,
        ) {
            SecondaryButton(stringResource(R.string.qr_cancel), onClick = actions::close)
        }
        QrStep.PairDone -> QrMessage(icon = PlimailIcons.Check, title = stringResource(R.string.qr_pair_done), progress = true) {}
        QrStep.Loading -> QrMessage(icon = QrIcons.Monitor, title = stringResource(R.string.qr_loading), progress = true) {
            SecondaryButton(stringResource(R.string.qr_cancel), onClick = actions::close)
        }
        QrStep.Approved -> QrMessage(
            icon = PlimailIcons.Check,
            title = stringResource(R.string.qr_approved_title),
            body = stringResource(R.string.qr_approved_body),
        ) {
            PrimaryButton(stringResource(R.string.qr_close), onClick = actions::close)
        }
        QrStep.Refused -> QrMessage(
            icon = PlimailIcons.Close,
            title = stringResource(R.string.qr_refused_title),
            body = stringResource(R.string.qr_refused_body),
        ) {
            PrimaryButton(stringResource(R.string.qr_close), onClick = actions::close)
        }
        is QrStep.Failed -> QrMessage(
            icon = QrIcons.Warning,
            title = stringResource(R.string.qr_failed_title),
            body = stringResource(step.error.message()),
            warning = true,
        ) {
            val unreachable = step.error == QrError.Unreachable
            PrimaryButton(
                stringResource(if (unreachable) R.string.qr_retry else R.string.qr_scan_again),
                onClick = actions::retry,
            )
            SecondaryButton(stringResource(R.string.qr_close), onClick = actions::close)
        }
        QrStep.Scanning, is QrStep.Approve -> Unit
    }
}
