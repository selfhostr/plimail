package io.selfhostr.plimail

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dagger.hilt.android.AndroidEntryPoint
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.settings.AppearanceStore
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    /** Réglages > Apparence: Système, Clair or Sombre. */
    @Inject
    lateinit var appearance: AppearanceStore

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            val mode by appearance.mode.collectAsStateWithLifecycle()
            PlimailTheme(dark = mode.isDark(isSystemInDarkTheme())) { PlimailNavHost() }
        }
    }
}
