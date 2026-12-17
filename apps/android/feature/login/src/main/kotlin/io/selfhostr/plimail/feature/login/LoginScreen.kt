package io.selfhostr.plimail.feature.login

import androidx.annotation.StringRes
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Checkbox
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import io.selfhostr.plimail.core.auth.TotpUri
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.auth.SignInError
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.PlimailTextField
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.PrimaryButton
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space

/** What the sign-in screen can do; the ViewModel in the app, no-ops in screenshot tests. */
interface LoginActions {
    fun onServer(value: String) {}
    fun onUsername(value: String) {}
    fun onPassword(value: String) {}
    fun onCode(value: String) {}
    fun useCredentials() {}
    fun backToWelcome() {}
    fun submitCredentials() {}
    fun submitCode() {}
    fun resend() {}
    fun toggleRecovery() {}
    fun restart() {}
    fun scanQr() {}
    fun submitEnrollment() {}
    fun onCodesNoted(value: Boolean) {}
    fun finishEnrollment() {}
}

@Composable
fun LoginRoute(onScanQr: () -> Unit, viewModel: LoginViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val actions = object : LoginActions {
        override fun onServer(value: String) = viewModel.onServer(value)
        override fun onUsername(value: String) = viewModel.onUsername(value)
        override fun onPassword(value: String) = viewModel.onPassword(value)
        override fun onCode(value: String) = viewModel.onCode(value)
        override fun useCredentials() = viewModel.useCredentials()
        override fun backToWelcome() = viewModel.backToWelcome()
        override fun submitCredentials() = viewModel.submitCredentials()
        override fun submitCode() = viewModel.submitCode()
        override fun resend() = viewModel.resend()
        override fun toggleRecovery() = viewModel.toggleRecovery()
        override fun restart() = viewModel.restart()
        override fun scanQr() = onScanQr()
        override fun submitEnrollment() = viewModel.submitEnrollment()
        override fun onCodesNoted(value: Boolean) = viewModel.onCodesNoted(value)
        override fun finishEnrollment() = viewModel.finishEnrollment()
    }
    LoginScreen(state, actions)
}

/** The welcome (QR code or credentials), then the server and password, then the second factor, in the mockups' style. */
@Composable
fun LoginScreen(state: LoginUiState, actions: LoginActions) {
    val back = if (state.step == LoginStep.Credentials && !state.loading) actions::backToWelcome else null
    AuthFrame(onBack = back) {
        when (val step = state.step) {
            LoginStep.Welcome -> Welcome(actions)
            LoginStep.Credentials, LoginStep.Done -> Credentials(state, actions)
            is LoginStep.Totp -> SecondFactor(state, actions, step.recovery, email = null)
            is LoginStep.EmailCode -> SecondFactor(state, actions, recovery = false, email = step)
            is LoginStep.Enrollment ->
                if (step.enrollmentToken == null) EnrollOnWeb(actions) else Enrollment(state, step, state.username.trim(), actions)
            is LoginStep.RecoveryCodes -> RecoveryCodes(state, step, actions)
        }
    }
}

/** Full height column, 24 on the sides, scrollable above the keyboard. Steps put a top group and a bottom group. */
@Composable
internal fun AuthFrame(onBack: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
            val viewport = maxHeight
            Box(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
                // The first child sits at the top, the last at the bottom (the buttons), as in the mockups.
                Column(
                    modifier = Modifier.widthIn(max = 440.dp).fillMaxWidth().heightIn(min = viewport)
                        .padding(start = Space.s12, end = Space.s12, top = 72.dp, bottom = 40.dp),
                    verticalArrangement = Arrangement.SpaceBetween,
                    content = content,
                )
            }
            // The round back button of the app's other screens (contacts, the QR scan's close), top left.
            if (onBack != null) {
                RoundIconButton(
                    PlimailIcons.Back,
                    stringResource(R.string.login_back),
                    onClick = onBack,
                    modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s4),
                )
            }
        }
    }
}

/** The app icon, "Plimail" and the line under it if any, centred. */
@Composable
private fun Brand(subtitle: String? = null) {
    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Space.s8)) {
        Image(rememberVectorPainter(AppIcon), contentDescription = null, modifier = Modifier.size(72.dp))
        Text(
            "Plimail",
            modifier = Modifier.semantics { heading() },
            style = TextStyle(fontSize = FontSize.display, fontWeight = FontWeight.SemiBold),
            color = PlimailTheme.colors.ink,
        )
        if (subtitle != null) {
            Text(subtitle, style = TextStyle(fontSize = FontSize.lg, textAlign = TextAlign.Center), color = PlimailTheme.colors.ink2)
        }
    }
}

/**
 * The launcher icon (app/src/main/res/drawable/ic_launcher_foreground.xml, apps/web/pwa-public/favicon.svg): the
 * light tray on its dark rounded square, in its own colours in both themes.
 */
private val AppIcon: ImageVector by lazy {
    val light = SolidColor(Color(0xFFECEEF1))
    ImageVector.Builder("PlimailAppIcon", 64.dp, 64.dp, 64f, 64f).apply {
        addPath(PathParser().parsePathString("M15 0H49A15 15 0 0 1 64 15V49A15 15 0 0 1 49 64H15A15 15 0 0 1 0 49V15A15 15 0 0 1 15 0Z").toNodes(), fill = SolidColor(Color(0xFF111419)))
        listOf("M11 35 19 17H45L53 35V47H11Z", "M11 35H23L27 41H37L41 35H53").forEach {
            addPath(PathParser().parsePathString(it).toNodes(), stroke = light, strokeLineWidth = 4.5f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }
        addPath(PathParser().parsePathString("M25 26H39").toNodes(), stroke = SolidColor(Color(0xFFE5E5E5)), strokeLineWidth = 4f, strokeLineCap = StrokeCap.Round)
    }.build()
}

/** The first screen: no server field, the QR code carries the address. */
@Composable
private fun ColumnScope.Welcome(actions: LoginActions) {
    Brand(stringResource(R.string.login_welcome))
    Spacer(Modifier.height(40.dp))
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        PrimaryButton(stringResource(R.string.login_scan_qr), onClick = actions::scanQr, icon = PlimailIcons.ScanQr)
        SecondaryButton(stringResource(R.string.login_with_password), onClick = actions::useCredentials)
    }
}

/** Server, username, password; back to the welcome at the top left. The server is contacted on "Se connecter" only. */
@Composable
private fun ColumnScope.Credentials(state: LoginUiState, actions: LoginActions) {
    Column {
        var showPassword by rememberSaveable { mutableStateOf(false) }
        Brand()
        Spacer(Modifier.height(40.dp))
        Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
            PlimailTextField(
                value = state.server,
                onValueChange = actions::onServer,
                label = stringResource(R.string.login_server),
                placeholder = stringResource(R.string.login_server_placeholder),
                error = state.serverError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false),
            )
            PlimailTextField(
                value = state.username,
                onValueChange = actions::onUsername,
                label = stringResource(R.string.login_username),
                error = state.usernameError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next, autoCorrectEnabled = false),
                fieldModifier = Modifier.semantics { contentType = ContentType.Username },
            )
            PlimailTextField(
                value = state.password,
                onValueChange = actions::onPassword,
                label = stringResource(R.string.login_password),
                error = state.passwordError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { actions.submitCredentials() }),
                visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
                fieldModifier = Modifier.semantics { contentType = ContentType.Password },
                trailing = {
                    val description = stringResource(if (showPassword) R.string.login_hide_password else R.string.login_show_password)
                    TextButton(
                        onClick = { showPassword = !showPassword },
                        modifier = Modifier.semantics { contentDescription = description },
                    ) { Text(stringResource(if (showPassword) R.string.login_hide else R.string.login_show)) }
                },
            )
            ErrorText(state.error)
        }
    }
    Spacer(Modifier.height(40.dp))
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        PrimaryButton(stringResource(R.string.login_submit), onClick = actions::submitCredentials, loading = state.loading)
    }
}

@Composable
private fun ColumnScope.SecondFactor(state: LoginUiState, actions: LoginActions, recovery: Boolean, email: LoginStep.EmailCode?) {
    Column {
        val hint = when {
            email != null && email.resent -> stringResource(R.string.second_resent, email.emailHint)
            email != null -> stringResource(R.string.second_email_hint, email.emailHint)
            recovery -> stringResource(R.string.second_recovery_hint)
            else -> stringResource(R.string.second_totp_hint)
        }
        Title(stringResource(R.string.second_title), hint)
        Spacer(Modifier.height(Space.s12))
        Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
            PlimailTextField(
                value = state.code,
                onValueChange = actions::onCode,
                label = stringResource(if (recovery) R.string.second_recovery_code else R.string.second_code),
                error = state.codeError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(
                    keyboardType = if (recovery) KeyboardType.Ascii else KeyboardType.NumberPassword,
                    imeAction = ImeAction.Done,
                    autoCorrectEnabled = false,
                ),
                keyboardActions = KeyboardActions(onDone = { actions.submitCode() }),
                fieldModifier = if (recovery) Modifier else Modifier.semantics { contentType = ContentType.SmsOtpCode },
            )
            ErrorText(state.error)
        }
    }
    Spacer(Modifier.height(40.dp))
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        PrimaryButton(stringResource(R.string.second_submit), onClick = actions::submitCode, loading = state.loading)
        if (email != null) {
            SecondaryButton(stringResource(R.string.second_resend), onClick = actions::resend, enabled = !state.loading)
        } else {
            SecondaryButton(
                stringResource(if (recovery) R.string.second_use_totp else R.string.second_use_recovery),
                onClick = actions::toggleRecovery,
                enabled = !state.loading,
            )
        }
        TextButton(onClick = actions::restart, enabled = !state.loading, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.second_back), color = PlimailTheme.colors.ink2)
        }
    }
}

/** A server before the enrollment routes: the user turns the second factor on in the web app. */
@Composable
private fun ColumnScope.EnrollOnWeb(actions: LoginActions) {
    Column {
        Title(stringResource(R.string.enroll_title), stringResource(R.string.enroll_hint))
    }
    Spacer(Modifier.height(40.dp))
    SecondaryButton(stringResource(R.string.back_to_login), onClick = actions::restart)
}

@Composable
private fun ColumnScope.Enrollment(state: LoginUiState, step: LoginStep.Enrollment, username: String, actions: LoginActions) {
    val setup = step.setup
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var notice by remember { mutableStateOf<Int?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
        Title(stringResource(R.string.enroll_title), stringResource(R.string.enroll_steps))
        if (setup == null) {
            Text(stringResource(R.string.enroll_loading), style = TextStyle(fontSize = FontSize.lg), color = PlimailTheme.colors.ink2)
        } else {
            SecondaryButton(
                stringResource(R.string.enroll_open_app),
                onClick = {
                    val link = Intent(Intent.ACTION_VIEW, Uri.parse(TotpUri.build(username, setup.secret)))
                    notice = try {
                        context.startActivity(link)
                        null
                    } catch (_: ActivityNotFoundException) {
                        R.string.enroll_no_app
                    }
                },
                icon = PlimailIcons.Key,
            )
            notice?.let { Text(stringResource(it), color = PlimailTheme.colors.warningInk, style = TextStyle(fontSize = FontSize.base)) }
            Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                Text(stringResource(R.string.enroll_secret), style = TextStyle(fontSize = FontSize.base), color = PlimailTheme.colors.ink2)
                Text(
                    TotpUri.grouped(setup.secret),
                    modifier = Modifier.semantics { contentDescription = setup.secret.toList().joinToString(" ") },
                    style = TextStyle(fontSize = FontSize.xl, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Medium),
                    color = PlimailTheme.colors.ink,
                )
                TextButton(onClick = { scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("secret", setup.secret))) } }) {
                    Text(stringResource(R.string.enroll_copy_secret))
                }
            }
            QrImage(setup.qrCode)
            Text(stringResource(R.string.enroll_qr_hint), style = TextStyle(fontSize = FontSize.base), color = PlimailTheme.colors.ink2)
            PlimailTextField(
                value = state.code,
                onValueChange = actions::onCode,
                label = stringResource(R.string.second_code),
                error = state.codeError?.let { stringResource(it.message()) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done, autoCorrectEnabled = false),
                keyboardActions = KeyboardActions(onDone = { actions.submitEnrollment() }),
                fieldModifier = Modifier.semantics { contentType = ContentType.SmsOtpCode },
            )
            ErrorText(state.error)
        }
        if (setup == null) ErrorText(state.error)
    }
    Spacer(Modifier.height(40.dp))
    Column(verticalArrangement = Arrangement.spacedBy(Space.s6)) {
        PrimaryButton(stringResource(R.string.enroll_submit), onClick = actions::submitEnrollment, loading = state.loading, enabled = setup != null)
        TextButton(onClick = actions::restart, enabled = !state.loading, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.second_back), color = PlimailTheme.colors.ink2)
        }
    }
}

/** The QR of the server (`data:image/png;base64,...`), on white so any authenticator reads it, for a second device. */
@Composable
private fun QrImage(dataUrl: String) {
    val bitmap = remember(dataUrl) { decodeDataUrl(dataUrl) } ?: return
    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Image(
            bitmap = bitmap,
            contentDescription = stringResource(R.string.enroll_qr_description),
            filterQuality = FilterQuality.None,
            modifier = Modifier.size(200.dp).background(Color.White).padding(Space.s4),
        )
    }
}

internal fun decodeDataUrl(dataUrl: String): ImageBitmap? = runCatching {
    val bytes = Base64.decode(dataUrl.substringAfter("base64,"), Base64.DEFAULT)
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
}.getOrNull()

@Composable
private fun ColumnScope.RecoveryCodes(state: LoginUiState, step: LoginStep.RecoveryCodes, actions: LoginActions) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val text = step.codes.joinToString("\n")
    Column(verticalArrangement = Arrangement.spacedBy(Space.s8)) {
        Title(stringResource(R.string.codes_title), stringResource(R.string.codes_hint))
        Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
            step.codes.forEach {
                Text(it, style = TextStyle(fontSize = FontSize.xl, fontFamily = FontFamily.Monospace), color = PlimailTheme.colors.ink)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
            SecondaryButton(
                stringResource(R.string.codes_copy),
                onClick = { scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("recovery codes", text))) } },
                modifier = Modifier.weight(1f),
            )
            SecondaryButton(
                stringResource(R.string.codes_share),
                onClick = {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                    context.startActivity(Intent.createChooser(send, null))
                },
                modifier = Modifier.weight(1f),
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth().toggleable(
                value = state.codesNoted,
                role = Role.Checkbox,
                onValueChange = actions::onCodesNoted,
            ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(checked = state.codesNoted, onCheckedChange = null)
            Spacer(Modifier.width(Space.s6))
            Text(stringResource(R.string.codes_noted), style = TextStyle(fontSize = FontSize.lg), color = PlimailTheme.colors.ink)
        }
    }
    Spacer(Modifier.height(40.dp))
    PrimaryButton(stringResource(R.string.codes_continue), onClick = actions::finishEnrollment, enabled = state.codesNoted)
}

@Composable
private fun Title(title: String, hint: String) {
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        Text(
            title,
            modifier = Modifier.semantics { heading() },
            style = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold),
            color = PlimailTheme.colors.ink,
        )
        Text(hint, style = TextStyle(fontSize = FontSize.lg), color = PlimailTheme.colors.ink2)
    }
}

@Composable
private fun ErrorText(error: SignInError?) {
    if (error == null) return
    Text(stringResource(error.message()), color = PlimailTheme.colors.warningInk, style = TextStyle(fontSize = FontSize.base))
}

@StringRes
internal fun FieldError.message(): Int = when (this) {
    FieldError.Required -> R.string.error_required
    FieldError.ServerUrl -> R.string.error_server_url
}

@StringRes
internal fun SignInError.message(): Int = when (this) {
    SignInError.Credentials -> R.string.error_credentials
    SignInError.InvalidCode -> R.string.error_code
    SignInError.InvalidEmailCode -> R.string.error_email_code
    SignInError.TooManyAttempts -> R.string.error_too_many
    SignInError.TimedOut -> R.string.error_timed_out
    SignInError.PasswordSignInDisabled -> R.string.error_password_off
    SignInError.TooManyDevices -> R.string.error_too_many_devices
    SignInError.SmtpDisabled -> R.string.error_smtp_off
    SignInError.CodeNotSent -> R.string.error_code_not_sent
    SignInError.ResendWait -> R.string.error_resend_wait
    SignInError.NotPlimail -> R.string.error_not_plimail
    SignInError.Unreachable -> R.string.error_unreachable
    SignInError.Server -> R.string.error_server
}
