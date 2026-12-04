package io.selfhostr.plimail.feature.settings

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import kotlinx.serialization.Serializable

/** The settings tab (docs/design/mobile/Settings.dc.html) and its screens. */
@Serializable
data object SettingsGraph

@Serializable
data object SettingsDestination

@Serializable
data object AccountsDestination

@Serializable
data object SignaturesDestination

/** [id] null: a new signature. */
@Serializable
data class SignatureEditDestination(val id: String? = null)

@Serializable
data object NotificationsDestination

@Serializable
data object AppearanceDestination

@Serializable
data object LockSettingsDestination

/** [mode] is a [PinEditMode] name. */
@Serializable
data class PinEditDestination(val mode: String)

@Serializable
data object DevicesDestination

@Serializable
data object AboutDestination

/**
 * Sign-out goes through `SessionRepository`: the app's NavHost sees the state turn `SignedOut` and shows the
 * sign-in. [appVersion] is the app's `versionName`, shown under À propos.
 */
fun NavGraphBuilder.settingsGraph(navController: NavController, appVersion: String) {
    val back: () -> Unit = { navController.popBackStack() }
    navigation<SettingsGraph>(startDestination = SettingsDestination) {
        composable<SettingsDestination> {
            SettingsRoute(
                onOpen = { entry ->
                    navController.navigate(
                        when (entry) {
                            SettingsEntry.Accounts -> AccountsDestination
                            SettingsEntry.Signatures -> SignaturesDestination
                            SettingsEntry.Notifications -> NotificationsDestination
                            SettingsEntry.Appearance -> AppearanceDestination
                            SettingsEntry.Lock -> LockSettingsDestination
                            SettingsEntry.Devices -> DevicesDestination
                            SettingsEntry.About -> AboutDestination
                        },
                    )
                },
            )
        }
        composable<AccountsDestination> { AccountsRoute(onBack = back) }
        composable<SignaturesDestination> { SignaturesRoute(onBack = back, onOpen = { navController.navigate(SignatureEditDestination(it)) }) }
        composable<SignatureEditDestination> { SignatureEditRoute(onDone = back) }
        composable<NotificationsDestination> { NotificationsRoute(onBack = back) }
        composable<AppearanceDestination> { AppearanceRoute(onBack = back) }
        composable<LockSettingsDestination> {
            LockSettingsRoute(onBack = back, onEditPin = { navController.navigate(PinEditDestination(it.name)) })
        }
        composable<PinEditDestination> { PinEditRoute(onDone = back) }
        composable<DevicesDestination> { DevicesRoute(onBack = back) }
        composable<AboutDestination> { AboutRoute(onBack = back, appVersion = appVersion) }
    }
}
