package io.selfhostr.plimail.feature.settings

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import androidx.navigation.toRoute
import kotlinx.serialization.Serializable

/** Réglages (iOS SettingsView), opened from the Boîtes page, and its screens. */
@Serializable
data object SettingsGraph

@Serializable
data object SettingsDestination

/** An account's form: edited or removed. */
@Serializable
data class AccountEditDestination(val id: String)

/** Adds an account, or signs [accountId] in again. */
@Serializable
data class AccountSignInDestination(val accountId: String? = null)

@Serializable
data object PromotionsDestination

@Serializable
data object PhoneBooksDestination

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
data object AboutDestination

@Serializable
data object NotificationsDestination

@Serializable
data object AppearanceDestination

@Serializable
data object AgendaSettingsDestination

@Serializable
data object LockSettingsDestination

@Serializable
data object RecoveryAddressDestination

/**
 * Sessions et appareils. [afterRefusal]: opened by "Ce n'était pas moi" on the approval screen of a browser
 * sign-in (the app navigates here from the QR scan), which adds a line on what to do next.
 */
@Serializable
data class DevicesDestination(val afterRefusal: Boolean = false)

/**
 * Sign-out goes through `SessionRepository`: the app's NavHost sees the state turn `SignedOut` and shows the
 * sign-in. [onScanQr] opens the QR scan of the sign-in module (the app wires it,
 * a feature does not depend on another).
 */
fun NavGraphBuilder.settingsGraph(
    navController: NavController,
    onScanQr: () -> Unit = {},
) {
    val back: () -> Unit = { navController.popBackStack() }
    navigation<SettingsGraph>(startDestination = SettingsDestination) {
        composable<SettingsDestination> {
            SettingsRoute(
                onBack = back,
                onOpenAccount = { navController.navigate(AccountEditDestination(it)) },
                onAddAccount = { navController.navigate(AccountSignInDestination()) { launchSingleTop = true } },
                onOpen = { entry ->
                    val destination: Any? = when (entry) {
                        SettingsEntry.Signatures -> SignaturesDestination
                        SettingsEntry.Promotions -> PromotionsDestination
                        SettingsEntry.PhoneBooks -> PhoneBooksDestination
                        SettingsEntry.Rules -> RulesDestination
                        SettingsEntry.Labels -> LabelsDestination
                        SettingsEntry.AutoReply -> AutoReplyDestination
                        SettingsEntry.Notifications -> NotificationsDestination
                        SettingsEntry.Appearance -> AppearanceDestination
                        SettingsEntry.Agenda -> AgendaSettingsDestination
                        SettingsEntry.Lock -> LockSettingsDestination
                        SettingsEntry.Recovery -> RecoveryAddressDestination
                        SettingsEntry.Devices -> DevicesDestination()
                        SettingsEntry.Pgp -> PgpDestination
                        SettingsEntry.About -> AboutDestination
                        SettingsEntry.ScanQr -> null
                    }
                    when {
                        destination != null -> navController.navigate(destination)
                        else -> onScanQr()
                    }
                },
            )
        }
        composable<AccountEditDestination> { entry ->
            val id = entry.toRoute<AccountEditDestination>().id
            AccountFormRoute(onDone = back, onSignInAgain = { navController.navigate(AccountSignInDestination(id)) { launchSingleTop = true } })
        }
        composable<AccountSignInDestination> { AccountSignInRoute(onDone = back) }
        composable<PromotionsDestination> { PromotionsSettingsRoute(onBack = back) }
        composable<PhoneBooksDestination> { PhoneBooksRoute(onBack = back) }
        composable<RulesDestination> { RulesRoute(onBack = back, onOpen = { navController.navigate(RuleEditDestination(it)) }) }
        composable<RuleEditDestination> { RuleEditRoute(onDone = back) }
        composable<LabelsDestination> { LabelsRoute(onBack = back) }
        composable<AutoReplyDestination> { AutoReplyRoute(onBack = back) }
        composable<SignaturesDestination> { SignaturesRoute(onBack = back, onOpen = { navController.navigate(SignatureEditDestination(it)) }) }
        composable<SignatureEditDestination> { SignatureEditRoute(onDone = back) }
        composable<NotificationsDestination> { NotificationsRoute(onBack = back) }
        composable<AppearanceDestination> { AppearanceRoute(onBack = back) }
        composable<AgendaSettingsDestination> { AgendaSettingsRoute(onBack = back) }
        composable<LockSettingsDestination> { LockSettingsRoute(onBack = back) }
        composable<RecoveryAddressDestination> { RecoveryAddressRoute(onBack = back) }
        composable<DevicesDestination> { DevicesRoute(onBack = back) }
        composable<PgpDestination> { PgpRoute(onBack = back) }
        composable<AboutDestination> { AboutScreen(onBack = back) }
    }
}
