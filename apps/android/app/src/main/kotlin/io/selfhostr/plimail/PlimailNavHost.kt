package io.selfhostr.plimail

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavDestination.Companion.hierarchy
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.feature.compose.ComposeMode
import io.selfhostr.plimail.feature.compose.composeGraph
import io.selfhostr.plimail.feature.compose.navigateToCompose
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.feature.agenda.AgendaDestination
import io.selfhostr.plimail.feature.agenda.agendaGraph
import io.selfhostr.plimail.feature.contacts.ContactsGraph
import io.selfhostr.plimail.feature.contacts.contactsGraph
import io.selfhostr.plimail.feature.login.LoginGraph
import io.selfhostr.plimail.feature.login.QrScanDestination
import io.selfhostr.plimail.feature.login.loginGraph
import io.selfhostr.plimail.feature.maillist.MailGraph
import io.selfhostr.plimail.feature.maillist.mailListGraph
import io.selfhostr.plimail.feature.settings.DevicesDestination
import io.selfhostr.plimail.feature.settings.SettingsGraph
import io.selfhostr.plimail.feature.settings.settingsGraph
import io.selfhostr.plimail.feature.mailread.mailReadGraph
import io.selfhostr.plimail.feature.mailread.navigateToRead

/**
 * One NavHost for the app. Each feature module adds its graph with a `NavGraphBuilder.<feature>Graph`
 * extension; the auth state picks the graph: a sign-in or a sign-out clears the back stack.
 */
@Composable
fun PlimailNavHost(app: AppViewModel = hiltViewModel()) {
    val auth by app.auth.collectAsStateWithLifecycle()
    val navController = rememberNavController()
    val signedIn = auth is AuthState.SignedIn
    val start: Any = if (signedIn) MailGraph else LoginGraph

    LaunchedEffect(signedIn) {
        val target: Any = if (signedIn) MailGraph else LoginGraph
        val current = navController.currentDestination ?: return@LaunchedEffect
        if (current.hierarchy.any { it.hasRoute(target::class) }) return@LaunchedEffect
        navController.navigate(target) { popUpTo(navController.graph.id) { inclusive = true } }
    }

    val onTab: (MainTab) -> Unit = { tab ->
        when (tab) {
            MainTab.Mail -> if (!navController.popBackStack(MailGraph, inclusive = false)) navController.navigate(MailGraph)
            MainTab.Agenda -> navController.navigate(AgendaDestination) { launchSingleTop = true }
            MainTab.Contacts -> navController.navigate(ContactsGraph) { launchSingleTop = true }
            MainTab.Settings -> navController.navigate(SettingsGraph) { launchSingleTop = true }
        }
    }

    NavHost(navController = navController, startDestination = start) {
        loginGraph(
            navController,
            onOpenSessions = {
                navController.navigate(DevicesDestination(afterRefusal = true)) { popUpTo<QrScanDestination> { inclusive = true } }
            },
        )
        composeGraph(navController)
        mailListGraph(
            navController,
            onOpenMessage = { navController.navigateToRead(it.id, it.threadId) },
            // Search lands with its own module.
            onCompose = { navController.navigateToCompose() },
            onSearch = {},
            onTab = onTab,
        )
        agendaGraph(onTab = onTab)
        contactsGraph(navController)
        settingsGraph(navController, appVersion = BuildConfig.VERSION_NAME, onScanQr = { navController.navigate(QrScanDestination) })
        mailReadGraph(
            onBack = { navController.popBackStack() },
            // The reader's modes have the same names as the composer's.
            onCompose = { mode, messageId -> navController.navigateToCompose(ComposeMode.valueOf(mode.name), messageId) },
        )
    }
}
