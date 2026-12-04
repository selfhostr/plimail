package io.selfhostr.plimail.feature.login

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import kotlinx.serialization.Serializable

/** The signed-out graph. The app leaves it when `SessionRepository.state` turns `SignedIn`. */
@Serializable
data object LoginGraph

@Serializable
data object LoginDestination

/**
 * The QR scan, outside [LoginGraph] so that a signed-in phone opens it too: signed out it pairs this phone
 * (flow A), signed in it approves a browser (flow B).
 */
@Serializable
data object QrScanDestination

/**
 * [onOpenSessions] opens Sessions et appareils of the settings after "Ce n'était pas moi" on the approval
 * screen (the app wires it, a feature does not depend on another); the QR scan leaves the back stack first.
 */
fun NavGraphBuilder.loginGraph(navController: NavController, onOpenSessions: () -> Unit = {}) {
    navigation<LoginGraph>(startDestination = LoginDestination) {
        composable<LoginDestination> { LoginRoute(onScanQr = { navController.navigate(QrScanDestination) }) }
    }
    qrGraph(navController, onOpenSessions)
}

/** Added by [loginGraph]; other screens open it with `navController.navigate(QrScanDestination)`. */
private fun NavGraphBuilder.qrGraph(navController: NavController, onOpenSessions: () -> Unit) {
    composable<QrScanDestination> { QrRoute(onClose = { navController.popBackStack() }, onOpenSessions = onOpenSessions) }
}
