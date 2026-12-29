package io.selfhostr.plimail.feature.lock

import android.content.Context
import android.content.ContextWrapper
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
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
import javax.crypto.Cipher

interface LockActions {
    fun digit(d: Int) {}
    fun delete() {}
    fun submit() {}
    fun biometric() {}
    fun askSignOut() {}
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
            override fun askSignOut() = viewModel.askSignOut()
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

/** What is said above the dots, for the state of the lock. */
@Composable
private fun message(state: LockUiState): String = when (state.error) {
    null -> when (state.triesLeft) {
        0 -> stringResource(if (state.biometricWaits) R.string.lock_prompt_biometric else R.string.lock_prompt)
        1 -> stringResource(R.string.lock_prompt_last)
        else -> stringResource(R.string.lock_prompt_left, state.triesLeft)
    }
    LockError.WrongPin, LockError.WrongPinOffline -> when (state.triesLeft) {
        0 -> stringResource(R.string.lock_error_wrong)
        1 -> stringResource(R.string.lock_error_wrong_last)
        else -> stringResource(R.string.lock_error_wrong_left, state.triesLeft)
    }
    LockError.Network -> stringResource(R.string.lock_error_network)
    LockError.Failed -> stringResource(R.string.lock_error_failed)
}

/** Everything [message] can say: the room above the keys is the longest one's, whatever shows. */
@Composable
private fun messages(): List<String> = listOf(
    stringResource(R.string.lock_prompt),
    stringResource(R.string.lock_prompt_biometric),
    stringResource(R.string.lock_prompt_left, 4),
    stringResource(R.string.lock_prompt_last),
    stringResource(R.string.lock_error_wrong),
    stringResource(R.string.lock_error_wrong_left, 4),
    stringResource(R.string.lock_error_wrong_last),
    stringResource(R.string.lock_error_network),
    stringResource(R.string.lock_error_failed),
)

/** The sizes of the screen, from the mockup's down to a small phone's: chosen once for a window and a text size. */
private class LockSizes(
    val top: Dp, val bottom: Dp, val avatar: Boolean, val dotsTop: Dp, val dotsBottom: Dp, val key: Dp, val gap: Dp,
) {
    val dots: Dp get() = dotsTop + DOT + dotsBottom
    val keypad: Dp get() = key * 4 + gap * 3

    companion object {
        val all = listOf(
            LockSizes(72.dp, 24.dp, true, 20.dp, 44.dp, 72.dp, 16.dp),
            LockSizes(32.dp, 12.dp, true, 16.dp, 28.dp, 64.dp, 12.dp),
            LockSizes(16.dp, 8.dp, false, 12.dp, 20.dp, 56.dp, 10.dp),
            LockSizes(8.dp, 4.dp, false, 8.dp, 12.dp, 48.dp, 8.dp),
        )
    }
}

private val DOT = 14.dp
private val AVATAR = 56.dp
private val SUBMIT = 52.dp
private val TitleStyle = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold)
private val MessageStyle = TextStyle(fontSize = FontSize.base, textAlign = TextAlign.Center)

/** Not the keyboard's inset: one still going away when the lock comes would move the keys. */
private val lockInsets: WindowInsets
    @Composable get() = WindowInsets.systemBars.union(WindowInsets.displayCutout)

/**
 * the mobile mockup Lock: avatar, title, the PIN dots, the 3 x 4 pad, then "Se déconnecter".
 *
 * A key hit by mistake costs a try, so the keys never move: the header has a height of its own, that of the longest
 * message, or what a small screen or a large text leaves, where the message then scrolls. In landscape, beside the keys.
 */
@Composable
fun LockScreen(state: LockUiState, actions: LockActions) {
    val colors = PlimailTheme.colors
    var confirm by rememberSaveable { mutableStateOf(false) }
    val signOut: @Composable (Dp) -> Unit = { height ->
        TextButton(onClick = { confirm = true; actions.askSignOut() }, enabled = !state.signingOut, modifier = Modifier.height(height)) {
            Text(stringResource(R.string.lock_sign_out), fontSize = FontSize.base, color = colors.ink2, maxLines = 1)
        }
    }
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        BoxWithConstraints(Modifier.fillMaxSize().windowInsetsPadding(lockInsets)) {
            val landscape = maxWidth > maxHeight && maxHeight < 560.dp
            val side = if (landscape || maxWidth < 360.dp) 24.dp else 40.dp
            val pane = if (landscape) (maxWidth - side * 3) / 2 else maxWidth - side * 2
            val measurer = rememberTextMeasurer()
            val density = LocalDensity.current
            val heightOf = { text: String, style: TextStyle ->
                with(density) { (measurer.measure(text, style, constraints = Constraints(maxWidth = pane.roundToPx())).size.height + 1).toDp() }
            }
            val title = heightOf(stringResource(R.string.lock_title), TitleStyle) + 6.dp
            val longest = messages().maxOf { heightOf(it, MessageStyle) }
            val signOutHeight = maxOf(Size.touch, heightOf(stringResource(R.string.lock_sign_out), MessageStyle) + 16.dp)
            val header = { avatar: Boolean -> (if (avatar) AVATAR + 16.dp else 0.dp) + title + longest }
            if (landscape) {
                val pad = 8.dp
                val gap = 8.dp
                val inside = maxHeight - pad * 2
                val room = (inside - 8.dp * 2 - DOT - SUBMIT - signOutHeight).coerceAtLeast(0.dp)
                Row(Modifier.fillMaxSize().padding(horizontal = side, vertical = pad), horizontalArrangement = Arrangement.spacedBy(side)) {
                    Column(Modifier.width(pane).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                        Header(state, room, avatar = header(true) <= room, cramped = header(false) > room)
                        Dots(state, 8.dp, 8.dp)
                        Submit(state, actions)
                        signOut(signOutHeight)
                    }
                    Box(Modifier.width(pane).fillMaxHeight(), contentAlignment = Alignment.Center) {
                        Keypad(state, actions, ((inside - gap * 3) / 4).coerceIn(36.dp, 72.dp), gap)
                    }
                }
            } else {
                val under = SUBMIT + signOutHeight
                val left = { sizes: LockSizes -> maxHeight - sizes.top - sizes.bottom - sizes.dots - sizes.keypad - under }
                val sizes = LockSizes.all.firstOrNull { header(it.avatar) <= left(it) } ?: LockSizes.all.last()
                val room = left(sizes).coerceAtLeast(0.dp)
                val needed = header(sizes.avatar)
                Column(
                    modifier = Modifier.fillMaxSize().padding(start = side, end = side, top = sizes.top, bottom = sizes.bottom),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Header(state, minOf(needed, room), sizes.avatar, cramped = needed > room)
                    Dots(state, sizes.dotsTop, sizes.dotsBottom)
                    Keypad(state, actions, sizes.key, sizes.gap)
                    Submit(state, actions)
                    Spacer(Modifier.weight(1f))
                    signOut(signOutHeight)
                }
            }
        }
    }
    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(stringResource(R.string.lock_sign_out_title)) },
            text = {
                val texts = listOfNotNull(
                    stringResource(R.string.lock_sign_out_body),
                    state.waitingShares.takeIf { it > 0 }?.let { pluralStringResource(io.selfhostr.plimail.core.ui.R.plurals.shares_erased, it, it) },
                    state.movesAtStake.takeIf { it > 0 }?.let { pluralStringResource(io.selfhostr.plimail.core.ui.R.plurals.moves_at_stake, it, it) },
                )
                Text(texts.joinToString(" "))
            },
            confirmButton = {
                TextButton(onClick = { confirm = false; actions.signOut() }) { Text(stringResource(if (state.movesAtStake > 0) io.selfhostr.plimail.core.ui.R.string.move_sign_out_anyway else R.string.lock_sign_out), color = colors.warningInk) }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.lock_cancel)) } },
        )
    }
}

/** [height] high whatever it says; [cramped], a warning takes the title's place, and scrolls if that is not enough. */
@Composable
private fun Header(state: LockUiState, height: Dp, avatar: Boolean, cramped: Boolean) {
    val colors = PlimailTheme.colors
    val text = message(state)
    val plain = text == stringResource(R.string.lock_prompt)
    Column(Modifier.fillMaxWidth().height(height), horizontalAlignment = Alignment.CenterHorizontally) {
        if (avatar) {
            Box(Modifier.padding(bottom = 16.dp).size(AVATAR).clip(CircleShape).background(colors.lineStrong), contentAlignment = Alignment.Center) {
                Text(state.initial, style = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold), color = colors.ink)
            }
        }
        if (!cramped || plain) {
            Text(
                stringResource(R.string.lock_title),
                modifier = Modifier.padding(bottom = 6.dp).semantics { heading() },
                style = TitleStyle.copy(textAlign = TextAlign.Center),
                color = colors.ink,
            )
        }
        Box(Modifier.fillMaxWidth().weight(1f).verticalScroll(remember(text) { ScrollState(0) }), contentAlignment = Alignment.TopCenter) {
            Text(
                text,
                modifier = Modifier.testTag(MESSAGE_TAG).semantics { liveRegion = LiveRegionMode.Polite },
                style = MessageStyle,
                color = if (plain || text == stringResource(R.string.lock_prompt_biometric)) colors.ink2 else colors.warningInk,
            )
        }
    }
}

internal const val MESSAGE_TAG = "lock_message"

/** "Déverrouiller", or the spinner: always the same height. */
@Composable
private fun Submit(state: LockUiState, actions: LockActions) {
    val colors = PlimailTheme.colors
    Box(Modifier.height(SUBMIT), contentAlignment = Alignment.Center) {
        if (state.busy) {
            CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp, color = colors.ink2)
        } else if (state.canSubmit) {
            TextButton(onClick = actions::submit) { Text(stringResource(R.string.lock_submit), color = colors.ink, fontSize = FontSize.input, maxLines = 1) }
        }
    }
}

@Composable
private fun Dots(state: LockUiState, top: Dp, bottom: Dp) {
    val colors = PlimailTheme.colors
    val label = if (state.pinLength != null) {
        stringResource(R.string.lock_dots, state.entered, state.pinLength)
    } else {
        stringResource(R.string.lock_dots_open, state.entered)
    }
    Row(
        modifier = Modifier.padding(top = top, bottom = bottom).semantics { contentDescription = label },
        horizontalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        repeat(state.dots) { i ->
            val filled = i < state.entered
            Box(
                Modifier.size(DOT).clip(CircleShape).then(
                    if (filled) Modifier.background(colors.ink) else Modifier.border(BorderStroke(2.dp, colors.connector), CircleShape),
                ),
            )
        }
    }
}

@Composable
private fun Keypad(state: LockUiState, actions: LockActions, key: Dp, gap: Dp) {
    val colors = PlimailTheme.colors
    Column(modifier = Modifier.widthIn(max = 320.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(gap)) {
        listOf(listOf(1, 2, 3), listOf(4, 5, 6), listOf(7, 8, 9)).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(28.dp)) {
                row.forEach { d -> Key(Modifier.weight(1f).height(key), enabled = !state.busy, onClick = { actions.digit(d) }) { DigitLabel(d, key) } }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(28.dp)) {
            if (state.biometric) {
                Key(Modifier.weight(1f).height(key), filled = false, onClick = actions::biometric) {
                    Icon(LockIcons.Biometric, contentDescription = stringResource(R.string.lock_biometric), modifier = Modifier.size(28.dp), tint = colors.ink2)
                }
            } else {
                Spacer(Modifier.weight(1f))
            }
            Key(Modifier.weight(1f).height(key), enabled = !state.busy, onClick = { actions.digit(0) }) { DigitLabel(0, key) }
            Key(Modifier.weight(1f).height(key), filled = false, enabled = !state.busy && state.entered > 0, onClick = actions::delete) {
                Icon(LockIcons.Delete, contentDescription = stringResource(R.string.lock_delete), modifier = Modifier.size(26.dp), tint = colors.ink2)
            }
        }
    }
}

@Composable
private fun DigitLabel(d: Int, key: Dp) {
    // The largest text stays inside a small key.
    val size = with(LocalDensity.current) { minOf(26.sp.toPx(), (key * 0.7f).toPx()).toSp() }
    Text(d.toString(), style = TextStyle(fontSize = size, fontWeight = FontWeight.Medium), color = PlimailTheme.colors.ink)
}

/** A round key, 72 high where there is room: filled for a digit, transparent for the biometric and delete keys. */
@Composable
private fun Key(modifier: Modifier, filled: Boolean = true, enabled: Boolean = true, onClick: () -> Unit, content: @Composable () -> Unit) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        shape = CircleShape,
        color = if (filled) PlimailTheme.colors.surface2 else androidx.compose.ui.graphics.Color.Transparent,
        modifier = modifier,
    ) {
        Box(contentAlignment = Alignment.Center) { content() }
    }
}
