package io.selfhostr.plimail.feature.lock

import android.content.Context
import android.content.ContextWrapper
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.auth.BiometricRequest
import io.selfhostr.plimail.core.auth.BiometricSupport
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space
import javax.crypto.Cipher

interface LockActions {
    fun digit(d: Int) {}
    fun delete() {}
    fun submit() {}
    fun biometric() {}
    fun signOut() {}
}

/**
 * The lock screen, shown by [LockGate] instead of the app; Retour is the gate's (the app to the background).
 *
 * With the fingerprint or face turned on (Réglages > Verrouillage), the system prompt opens by itself once the
 * screen is resumed, at a launch as on a return, once per stay in the foreground (as iOS): cancelled, it leaves
 * the key and the PIN, and its own sheet pausing the activity does not bring it back. A rotation keeps it asked.
 */
@Composable
fun LockRoute(viewModel: LockViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val activity = LocalContext.current.findFragmentActivity()
    val canBiometric = state.biometric && activity != null && BiometricSupport.available(activity)
    val title = stringResource(R.string.lock_biometric_title)
    val negative = stringResource(R.string.lock_biometric_negative)
    var prompted by rememberSaveable { mutableStateOf(false) }
    val turn = remember { PromptTurn() }
    val owner = LocalLifecycleOwner.current.lifecycle
    // Made with the screen, not with the request: after a rotation, an open prompt answers the new one.
    val biometricPrompt = remember(activity) {
        activity?.let {
            biometricPrompt(
                it,
                onSuccess = { cipher ->
                    turn.ended(visible = true)
                    viewModel.biometricSucceeded(cipher)
                },
                onEnd = { if (turn.ended(visible = owner.currentState.isAtLeast(Lifecycle.State.STARTED))) prompted = false },
            )
        }
    }
    val prompt: () -> Unit = {
        val request = if (canBiometric && !turn.open) viewModel.biometricRequest() else null
        if (request != null && biometricPrompt != null) {
            turn.opened(request)
            biometricPrompt.ask(request, title, negative)
        }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
        if (turn.stopped(changingConfigurations = activity?.isChangingConfigurations == true)) prompted = false
    }
    val lifecycle by owner.currentStateAsState()
    val resumed = lifecycle.isAtLeast(Lifecycle.State.RESUMED)
    LaunchedEffect(canBiometric, resumed, prompted) {
        if (canBiometric && resumed && !prompted) {
            prompted = true
            prompt()
        }
    }
    LockScreen(
        state.copy(biometric = canBiometric),
        object : LockActions {
            override fun digit(d: Int) = viewModel.digit(d)
            override fun delete() = viewModel.delete()
            override fun submit() = viewModel.submit()
            override fun biometric() = prompt()
            override fun signOut() = viewModel.signOut()
        },
    )
}

/** BiometricPrompt needs the FragmentActivity, which a themed context may wrap. */
private tailrec fun Context.findFragmentActivity(): FragmentActivity? = when (this) {
    is FragmentActivity -> this
    is ContextWrapper -> baseContext.findFragmentActivity()
    else -> null
}

/**
 * Whether a prompt is open (never two at once), and when the next stay in the foreground asks again by itself:
 * [stopped] and [ended] say so. The strong prompt never outlives a stop, and not every version of Android tells its end
 * then. The weak one may be the phone's screen lock, a full activity over the app before Android 11: that stop is
 * no leave, unless it ends while the app is still away.
 */
internal class PromptTurn {
    private var request: BiometricRequest? = null
    val open: Boolean get() = request != null

    fun opened(request: BiometricRequest) {
        this.request = request
    }

    fun ended(visible: Boolean): Boolean {
        request = null
        return !visible
    }

    fun stopped(changingConfigurations: Boolean): Boolean {
        if (changingConfigurations || request == BiometricRequest.Weak) return false
        request = null
        return true
    }
}

private fun biometricPrompt(activity: FragmentActivity, onSuccess: (Cipher?) -> Unit, onEnd: () -> Unit) = BiometricPrompt(
    activity,
    ContextCompat.getMainExecutor(activity),
    object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) =
            onSuccess(result.cryptoObject?.cipher)

        /** Cancelled, "Utiliser le code PIN", too many tries: the PIN pad stays, the key asks again. */
        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = onEnd()
    },
)

/**
 * The strong kind: `BIOMETRIC_STRONG` bound to the Keystore key, with "Utiliser le code PIN" to close it. The
 * weak kind: `BIOMETRIC_WEAK | DEVICE_CREDENTIAL`, where the system offers the phone's own screen lock instead
 * (no negative button is allowed then).
 */
private fun BiometricPrompt.ask(request: BiometricRequest, title: String, negative: String) {
    val info = BiometricPrompt.PromptInfo.Builder().setTitle(title)
    when (request) {
        is BiometricRequest.Strong -> authenticate(
            info.setNegativeButtonText(negative).setAllowedAuthenticators(BIOMETRIC_STRONG).build(),
            BiometricPrompt.CryptoObject(request.cipher),
        )
        BiometricRequest.Weak -> authenticate(info.setAllowedAuthenticators(BIOMETRIC_WEAK or DEVICE_CREDENTIAL).build())
    }
}

/** the mobile mockup Lock: avatar, title, the PIN dots, the 3 x 4 pad, then "Se déconnecter". */
@Composable
fun LockScreen(state: LockUiState, actions: LockActions) {
    val colors = PlimailTheme.colors
    var confirm by rememberSaveable { mutableStateOf(false) }
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(
            modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(start = 40.dp, end = 40.dp, top = 72.dp, bottom = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(Modifier.size(56.dp).clip(CircleShape).background(colors.lineStrong), contentAlignment = Alignment.Center) {
                Text(state.initial, style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold), color = colors.ink)
            }
            Text(
                stringResource(R.string.lock_title),
                modifier = Modifier.padding(top = 16.dp, bottom = 6.dp).semantics { heading() },
                style = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
            )
            val error = state.error
            Text(
                when (error) {
                    null -> stringResource(R.string.lock_prompt)
                    LockError.WrongPin, LockError.WrongPinOffline -> when (state.triesLeft) {
                        0 -> stringResource(R.string.lock_error_wrong)
                        1 -> stringResource(R.string.lock_error_wrong_last)
                        else -> stringResource(R.string.lock_error_wrong_left, state.triesLeft)
                    }
                    LockError.Network -> stringResource(R.string.lock_error_network)
                    LockError.Failed -> stringResource(R.string.lock_error_failed)
                },
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                style = TextStyle(fontSize = FontSize.base, textAlign = TextAlign.Center),
                color = if (error == null) colors.ink2 else colors.warningInk,
            )
            Dots(state)
            Keypad(state, actions)
            Box(Modifier.height(52.dp).padding(top = Space.s6), contentAlignment = Alignment.Center) {
                if (state.busy) {
                    CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = colors.ink2)
                } else if (state.canSubmit) {
                    TextButton(onClick = actions::submit) { Text(stringResource(R.string.lock_submit), color = colors.ink, fontSize = FontSize.input) }
                }
            }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = { confirm = true }, enabled = !state.signingOut, modifier = Modifier.heightIn(min = Size.touch)) {
                Text(stringResource(R.string.lock_sign_out), fontSize = FontSize.base, color = colors.ink2)
            }
        }
    }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.lock_sign_out_title)) },
            text = {
                val body = stringResource(R.string.lock_sign_out_body)
                Text(if (state.waitingShares > 0) body + " " + pluralStringResource(io.selfhostr.plimail.core.ui.R.plurals.shares_erased, state.waitingShares, state.waitingShares) else body)
            },
            confirmButton = {
                TextButton(onClick = { confirm = false; actions.signOut() }) { Text(stringResource(R.string.lock_sign_out), color = colors.warningInk) }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.lock_cancel)) } },
        )
    }
}

@Composable
private fun Dots(state: LockUiState) {
    val colors = PlimailTheme.colors
    val label = if (state.pinLength != null) {
        stringResource(R.string.lock_dots, state.entered, state.pinLength)
    } else {
        stringResource(R.string.lock_dots_open, state.entered)
    }
    Row(
        modifier = Modifier.padding(top = 36.dp, bottom = 44.dp).semantics { contentDescription = label },
        horizontalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        repeat(state.dots) { i ->
            val filled = i < state.entered
            Box(
                Modifier.size(14.dp).clip(CircleShape).then(
                    if (filled) Modifier.background(colors.ink) else Modifier.border(BorderStroke(2.dp, colors.connector), CircleShape),
                ),
            )
        }
    }
}

@Composable
private fun Keypad(state: LockUiState, actions: LockActions) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.fillMaxWidth().widthIn(max = 320.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        listOf(listOf(1, 2, 3), listOf(4, 5, 6), listOf(7, 8, 9)).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(28.dp)) {
                row.forEach { d -> Key(Modifier.weight(1f), enabled = !state.busy, onClick = { actions.digit(d) }) { DigitLabel(d) } }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(28.dp)) {
            if (state.biometric) {
                Key(Modifier.weight(1f), filled = false, onClick = actions::biometric) {
                    Icon(LockIcons.Biometric, contentDescription = stringResource(R.string.lock_biometric), modifier = Modifier.size(28.dp), tint = colors.ink2)
                }
            } else {
                Spacer(Modifier.weight(1f))
            }
            Key(Modifier.weight(1f), enabled = !state.busy, onClick = { actions.digit(0) }) { DigitLabel(0) }
            Key(Modifier.weight(1f), filled = false, enabled = !state.busy && state.entered > 0, onClick = actions::delete) {
                Icon(LockIcons.Delete, contentDescription = stringResource(R.string.lock_delete), modifier = Modifier.size(26.dp), tint = colors.ink2)
            }
        }
    }
}

@Composable
private fun DigitLabel(d: Int) {
    Text(d.toString(), style = TextStyle(fontSize = 26.sp, fontWeight = FontWeight.Medium), color = PlimailTheme.colors.ink)
}

/** A round key, 72 high: filled for a digit, transparent for the biometric and delete keys. */
@Composable
private fun Key(modifier: Modifier, filled: Boolean = true, enabled: Boolean = true, onClick: () -> Unit, content: @Composable () -> Unit) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        color = if (filled) PlimailTheme.colors.surface2 else androidx.compose.ui.graphics.Color.Transparent,
        modifier = modifier.height(72.dp),
    ) {
        Box(contentAlignment = Alignment.Center) { content() }
    }
}
