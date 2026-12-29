package io.selfhostr.plimail

import android.content.Intent
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.fragment.app.FragmentActivity
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.AndroidEntryPoint
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.designsystem.LocalToastSpace
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.ToastSpace
import io.selfhostr.plimail.core.push.EXTRA_OPEN_EVENT_ID
import io.selfhostr.plimail.core.push.EXTRA_OPEN_EVENT_RECURRENCE_ID
import io.selfhostr.plimail.core.push.EXTRA_OPEN_EVENT_START
import io.selfhostr.plimail.core.push.EXTRA_OPEN_CHAT_ID
import io.selfhostr.plimail.core.push.EXTRA_OPEN_CHAT_NAME
import io.selfhostr.plimail.core.push.EXTRA_OPEN_MESSAGE_ID
import io.selfhostr.plimail.core.ui.ActionToastHost
import io.selfhostr.plimail.core.ui.OfflineBanner
import io.selfhostr.plimail.core.ui.OwnEntry
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.agenda.EventToOpen
import io.selfhostr.plimail.feature.lock.LockGate
import io.selfhostr.plimail.feature.rooms.EXTRA_OPEN_CALL
import io.selfhostr.plimail.feature.lock.LockRoute
import io.selfhostr.plimail.feature.login.StartupScreen
import io.selfhostr.plimail.feature.settings.AppearanceStore
import io.selfhostr.plimail.feature.widgets.EXTRA_OPEN_AGENDA
import kotlinx.coroutines.launch
import javax.inject.Inject

/** A FragmentActivity (a ComponentActivity) for the biometric prompt of the lock screen. */
@AndroidEntryPoint
class MainActivity : FragmentActivity() {
    /** Réglages > Apparence: Système, Clair or Sombre. */
    @Inject
    lateinit var appearance: AppearanceStore

    @Inject
    lateinit var appLock: AppLock

    /** The same instance as `hiltViewModel()` in [PlimailApp]: both are the activity's. */
    private val app: AppViewModel by viewModels()

    @Inject
    lateinit var undo: UndoCenter

    /** The decorations around the photos, from the chat module. */
    @Inject
    lateinit var decorations: io.selfhostr.plimail.core.designsystem.DecorationSource

    private lateinit var cover: LockCover

    override fun onCreate(savedInstanceState: Bundle?) {
        // First of all, and at a recreation too (the system gives the first intent back): an outside app's intent keeps
        // only that it started the app. Navigation and the view models would read the rest by themselves.
        val redundant = isRedundantLauncherStart(isTaskRoot, intent)
        intent = OwnEntry.kept(intent)
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // The icon tapped over a running app that was started by something else (notification, widget, share, mailto).
        if (savedInstanceState == null && redundant) {
            finish()
            return
        }
        // Not on a recreation: the notification's message was opened the first time.
        if (savedInstanceState == null) {
            openFromNotification(intent)
            openMailto(intent)
        }
        // No mail in screenshots or the recents thumbnail once a PIN is set, nor while locked; set before the
        // first frame, then followed (a PIN set or removed, the lock showing).
        secureWindow(appLock.secureNow())
        lifecycleScope.launch { appLock.secure.collect(::secureWindow) }
        cover = LockCover(findViewById(android.R.id.content))
        lifecycleScope.launch { appLock.locked.collect { if (!it) cover.unlocked() } }
        setContent {
            val mode by appearance.mode.collectAsStateWithLifecycle()
            PlimailTheme(dark = mode.isDark(isSystemInDarkTheme())) {
                // The window's background is the canvas of the system's mode (values-night); Réglages >
                // Apparence can differ from it, so the window follows the app's canvas: it shows in the gaps
                // of a transition, a rotation or the keyboard's resize, never a light flash in dark.
                val canvas = PlimailTheme.colors.canvas
                SideEffect { window.setBackgroundDrawable(ColorDrawable(canvas.toArgb())) }
                val signedIn by app.auth.collectAsStateWithLifecycle()
                val account = (signedIn as? AuthState.SignedIn)?.session?.let { "${it.serverUrl}|${it.deviceId}|${it.username}" }
                ProvideDecorations(decorations, account) { PlimailApp(undo, cover::lockShown) }
            }
        }
    }

    /** The lock was decided just before (ProcessLifecycleOwner's start); no frame was drawn since. */
    override fun onResume() {
        super.onResume()
        if (::cover.isInitialized) cover.resumed(appLock.locked.value)
    }

    override fun onNewIntent(intent: Intent) {
        val kept = OwnEntry.kept(intent)
        super.onNewIntent(kept)
        openFromNotification(kept)
        openMailto(kept)
    }

    /** A link parsed by [MailtoEntryActivity]: only that hand-off is read, never an outside app's own intent. */
    private fun openMailto(intent: Intent?) {
        MailtoHandOff.read(intent)?.let(app::openMailto)
    }

    /** The app's own notifications, widgets and shortcuts ([OwnEntry]): any other intent comes here empty. */
    private fun openFromNotification(intent: Intent?) {
        intent?.getStringExtra(EXTRA_OPEN_MESSAGE_ID)?.takeIf { it.isNotBlank() }?.let(app::openMessage)
        intent?.getStringExtra(EXTRA_OPEN_CHAT_ID)?.takeIf { it.isNotBlank() }
            ?.let { app.openChat(it, intent?.getStringExtra(EXTRA_OPEN_CHAT_NAME).orEmpty()) }
        // A tapped call notification: the call screen of the room the user is in.
        if (intent?.getBooleanExtra(EXTRA_OPEN_CALL, false) == true) app.openCall()
        // A tapped agenda widget.
        if (intent?.getBooleanExtra(EXTRA_OPEN_AGENDA, false) == true) app.openAgenda()
        // A tapped reminder: the Agenda on its event.
        intent?.getStringExtra(EXTRA_OPEN_EVENT_ID)?.takeIf { it.isNotBlank() }?.let { id ->
            val start = intent.getStringExtra(EXTRA_OPEN_EVENT_START).orEmpty()
            app.openEvent(EventToOpen(id, intent.getStringExtra(EXTRA_OPEN_EVENT_RECURRENCE_ID)?.takeIf { it.isNotEmpty() }, start))
        }
    }

    private fun secureWindow(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
}

/**
 * The app under its lock: while locked, [LockGate] shows the lock screen instead of the app, whose dialogs,
 * sheets and menus (windows of their own) would otherwise stay above the lock. The app's saved state (the back
 * stack, each screen's) comes back at the unlock. Until the accounts are known, [StartupScreen] covers the app
 * (not the lock), which is then hidden from accessibility services and the focus.
 */
@Composable
private fun PlimailApp(undo: UndoCenter, onLockShown: (Boolean) -> Unit, app: AppViewModel = hiltViewModel()) {
    val locked by app.locked.collectAsStateWithLifecycle()
    val auth by app.auth.collectAsStateWithLifecycle()
    val online by app.online.collectAsStateWithLifecycle()
    val starting by app.starting.collectAsStateWithLifecycle()
    if (auth is AuthState.Unavailable) {
        val moves by app.movesAtStake.collectAsStateWithLifecycle()
        SessionUnavailableScreen(onRetry = app::retrySession, onSignOut = app::askSignOut, moves, onAnyway = app::signOut, onStay = app::stay)
        return
    }
    val showLock = locked && auth is AuthState.SignedIn
    // Never over the lock: locked, no screen of the app is there to load the accounts, and the lock waits for nothing.
    val covered = starting && !showLock
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(showLock) {
        if (showLock) {
            focus.clearFocus(force = true)
            keyboard?.hide()
        }
    }
    val activity = LocalActivity.current
    // Under the startup view, the app is out of reach of TalkBack and of the focus.
    val hidden = if (covered) {
        Modifier.clearAndSetSemantics {}.focusProperties { onEnter = { cancelFocusChange() } }.focusGroup()
    } else {
        Modifier
    }
    // Signed in only: the sign-in says on its own that the server cannot be reached.
    val offline = !online && auth is AuthState.SignedIn
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().then(hidden)) {
            LockGate(showLock, onLockedBack = { activity?.moveTaskToBack(true) }, lock = {
                DisposableEffect(Unit) {
                    onLockShown(true)
                    onDispose { onLockShown(false) }
                }
                LockRoute()
            }) {
                Column(Modifier.fillMaxSize()) {
                    if (offline) OfflineBanner()
                    // Under the banner, the screens start below it: it took the status bar.
                    Box(Modifier.weight(1f).then(if (offline) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) {
                        // Over every screen: the bars at the bottom tell the toast where to sit, the floating button steps aside.
                        val toastSpace = remember { ToastSpace() }
                        CompositionLocalProvider(LocalToastSpace provides toastSpace) {
                            PlimailNavHost(app)
                            ActionToastHost(undo)
                        }
                    }
                }
            }
        }
        // The splash's icon until the accounts are known, then the app as it is.
        if (covered) StartupScreen()
    }
}
