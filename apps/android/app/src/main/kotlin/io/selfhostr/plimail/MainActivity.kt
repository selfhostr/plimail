package io.selfhostr.plimail

import android.content.Intent
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.view.WindowManager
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.AndroidEntryPoint
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.push.EXTRA_OPEN_MESSAGE_ID
import io.selfhostr.plimail.core.ui.ActionToastHost
import io.selfhostr.plimail.core.ui.OfflineBanner
import io.selfhostr.plimail.core.ui.UndoCenter
import io.selfhostr.plimail.feature.lock.LockRoute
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

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Not on a recreation: the notification's message was opened the first time.
        if (savedInstanceState == null) openFromNotification(intent)
        // No mail in screenshots or the recents thumbnail once a PIN is set, nor while locked; set before the
        // first frame, then followed (a PIN set or removed, the lock showing).
        secureWindow(appLock.secureNow())
        lifecycleScope.launch { appLock.secure.collect(::secureWindow) }
        setContent {
            val mode by appearance.mode.collectAsStateWithLifecycle()
            PlimailTheme(dark = mode.isDark(isSystemInDarkTheme())) {
                // The window's background is the canvas of the system's mode (values-night); Réglages >
                // Apparence can differ from it, so the window follows the app's canvas: it shows in the gaps
                // of a transition, a rotation or the keyboard's resize, never a light flash in dark.
                val canvas = PlimailTheme.colors.canvas
                SideEffect { window.setBackgroundDrawable(ColorDrawable(canvas.toArgb())) }
                PlimailApp(undo)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openFromNotification(intent)
    }

    private fun openFromNotification(intent: Intent?) {
        intent?.getStringExtra(EXTRA_OPEN_MESSAGE_ID)?.takeIf { it.isNotBlank() }?.let(app::openMessage)
        // A tapped agenda widget.
        if (intent?.getBooleanExtra(EXTRA_OPEN_AGENDA, false) == true) app.openAgenda()
    }

    private fun secureWindow(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
}

/**
 * The app under its lock: the lock screen covers the NavHost, which stays composed (its back stack is kept)
 * but hidden from accessibility services and out of reach of the focus (a hardware keyboard, the IME of a
 * field focused before the lock) while locked. The lock screen's Surface takes every touch.
 */
@Composable
private fun PlimailApp(undo: UndoCenter, app: AppViewModel = hiltViewModel()) {
    val locked by app.locked.collectAsStateWithLifecycle()
    val auth by app.auth.collectAsStateWithLifecycle()
    val online by app.online.collectAsStateWithLifecycle()
    if (auth is AuthState.Unavailable) {
        SessionUnavailableScreen(onRetry = app::retrySession, onSignOut = app::signOut)
        return
    }
    val showLock = locked && auth is AuthState.SignedIn
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(showLock) {
        if (showLock) {
            focus.clearFocus(force = true)
            keyboard?.hide()
        }
    }
    val hidden = if (showLock) {
        Modifier.clearAndSetSemantics {}.focusProperties { onEnter = { cancelFocusChange() } }.focusGroup()
    } else {
        Modifier
    }
    // Signed in only: the sign-in says on its own that the server cannot be reached.
    val offline = !online && auth is AuthState.SignedIn
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().then(hidden)) {
            if (offline) OfflineBanner()
            // Under the banner, the screens start below it: it took the status bar.
            Box(Modifier.weight(1f).then(if (offline) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) {
                PlimailNavHost(app)
                // Over every screen, above the bottom bar and the Écrire button of the lists.
                ActionToastHost(undo, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 136.dp))
            }
        }
        if (showLock) LockRoute()
    }
}
