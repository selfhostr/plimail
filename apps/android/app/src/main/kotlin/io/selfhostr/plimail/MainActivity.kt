package io.selfhostr.plimail

import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.fragment.app.FragmentActivity
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.AndroidEntryPoint
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.lock.LockRoute
import io.selfhostr.plimail.feature.settings.AppearanceStore
import javax.inject.Inject

/** A FragmentActivity (a ComponentActivity) for the biometric prompt of the lock screen. */
@AndroidEntryPoint
class MainActivity : FragmentActivity() {
    /** Réglages > Apparence: Système, Clair or Sombre. */
    @Inject
    lateinit var appearance: AppearanceStore

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            val mode by appearance.mode.collectAsStateWithLifecycle()
            PlimailTheme(dark = mode.isDark(isSystemInDarkTheme())) { PlimailApp() }
        }
    }
}

/**
 * The app under its lock: the lock screen covers the NavHost, which stays composed (its back stack is kept)
 * but hidden from accessibility services while locked.
 */
@Composable
private fun PlimailApp(app: AppViewModel = hiltViewModel()) {
    val locked by app.locked.collectAsStateWithLifecycle()
    val auth by app.auth.collectAsStateWithLifecycle()
    val showLock = locked && auth is AuthState.SignedIn
    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().then(if (showLock) Modifier.clearAndSetSemantics {} else Modifier)) { PlimailNavHost(app) }
        if (showLock) LockRoute()
    }
}
