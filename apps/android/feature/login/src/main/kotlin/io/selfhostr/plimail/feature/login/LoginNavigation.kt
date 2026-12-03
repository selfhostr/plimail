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

@Serializable
data object QrScanDestination

fun NavGraphBuilder.loginGraph(navController: NavController) {
    navigation<LoginGraph>(startDestination = LoginDestination) {
        composable<LoginDestination> { LoginRoute(onScanQr = { navController.navigate(QrScanDestination) }) }
        composable<QrScanDestination> { QrScanScreen(onBack = { navController.popBackStack() }) }
    }
}
