package io.selfhostr.plimail.feature.settings

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import kotlinx.serialization.Serializable

/** Réglages (iOS SettingsView), opened from the Boîtes page, and its screens. */
@Serializable
data object SettingsGraph

@Serializable
data object SettingsDestination

/** An account's form: the phone edits and removes accounts, it does not add one. */
@Serializable
data class AccountEditDestination(val id: String)

@Serializable
data object RulesDestination

/** [id] null: a new rule. */
@Serializable
data class RuleEditDestination(val id: String? = null)

@Serializable
data object LabelsDestination

@Serializable
data object AutoReplyDestination

@Serializable
data object SignaturesDestination

/** [id] null: a new signature. */
@Serializable
data class SignatureEditDestination(val id: String? = null)

@Serializable
data object PgpDestination

@Serializable
data object NotificationsDestination

@Serializable
data object AppearanceDestination

@Serializable
data object LockSettingsDestination

/** [mode] is a [PinEditMode] name. */
@Serializable
data class PinEditDestination(val mode: String)

/**
 * Sessions et appareils. [afterRefusal]: opened by "Ce n'était pas moi" on the approval screen of a browser
 * sign-in (the app navigates here from the QR scan), which adds a line on what to do next.
 */
@Serializable
data class DevicesDestination(val afterRefusal: Boolean = false)

/**
 * Sign-out goes through `SessionRepository`: the app's NavHost sees the state turn `SignedOut` and shows the
 * sign-in. [onScanQr] opens the QR scan of the sign-in module and [onOpenTasks] the Tâches screen (the app wires
 * them, a feature does not depend on another).
 */
fun NavGraphBuilder.settingsGraph(
    navController: NavController,
    onScanQr: () -> Unit = {},
    onOpenTasks: () -> Unit = {},
) {
    val back: () -> Unit = { navController.popBackStack() }
    navigation<SettingsGraph>(startDestination = SettingsDestination) {
        composable<SettingsDestination> {
            SettingsRoute(
                onBack = back,
                onOpenAccount = { navController.navigate(AccountEditDestination(it)) },
                onOpen = { entry ->
                    val destination: Any? = when (entry) {
                        SettingsEntry.Signatures -> SignaturesDestination
                        SettingsEntry.Rules -> RulesDestination
                        SettingsEntry.Labels -> LabelsDestination
                        SettingsEntry.AutoReply -> AutoReplyDestination
                        SettingsEntry.Notifications -> NotificationsDestination
                        SettingsEntry.Appearance -> AppearanceDestination
                        SettingsEntry.Lock -> LockSettingsDestination
                        SettingsEntry.Devices -> DevicesDestination()
                        SettingsEntry.Pgp -> PgpDestination
                        SettingsEntry.ScanQr, SettingsEntry.Tasks -> null
                    }
                    when {
                        destination != null -> navController.navigate(destination)
                        entry == SettingsEntry.Tasks -> onOpenTasks()
                        else -> onScanQr()
                    }
                },
            )
        }
        composable<AccountEditDestination> { AccountFormRoute(onDone = back) }
        composable<RulesDestination> { RulesRoute(onBack = back, onOpen = { navController.navigate(RuleEditDestination(it)) }) }
        composable<RuleEditDestination> { RuleEditRoute(onDone = back) }
        composable<LabelsDestination> { LabelsRoute(onBack = back) }
        composable<AutoReplyDestination> { AutoReplyRoute(onBack = back) }
        composable<SignaturesDestination> { SignaturesRoute(onBack = back, onOpen = { navController.navigate(SignatureEditDestination(it)) }) }
        composable<SignatureEditDestination> { SignatureEditRoute(onDone = back) }
        composable<NotificationsDestination> { NotificationsRoute(onBack = back) }
        composable<AppearanceDestination> { AppearanceRoute(onBack = back) }
        composable<LockSettingsDestination> {
            LockSettingsRoute(onBack = back, onEditPin = { navController.navigate(PinEditDestination(it.name)) })
        }
        composable<PinEditDestination> { PinEditRoute(onDone = back) }
        composable<DevicesDestination> { DevicesRoute(onBack = back) }
        composable<PgpDestination> { PgpRoute(onBack = back) }
    }
}
