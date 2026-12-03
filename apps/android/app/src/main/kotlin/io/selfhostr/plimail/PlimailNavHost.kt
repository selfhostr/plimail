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
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.feature.login.LoginGraph
import io.selfhostr.plimail.feature.login.loginGraph
import io.selfhostr.plimail.feature.maillist.MailGraph
import io.selfhostr.plimail.feature.maillist.mailListGraph
import io.selfhostr.plimail.feature.mailread.mailReadGraph
import io.selfhostr.plimail.feature.mailread.navigateToRead
import kotlinx.serialization.Serializable

/** Réglages until `feature/settings` lands: who is signed in, and the sign-out. */
@Serializable
data object HomeDestination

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

    NavHost(navController = navController, startDestination = start) {
        loginGraph(navController)
        mailListGraph(
            navController,
            onOpenMessage = { navController.navigateToRead(it.id, it.threadId) },
            // Compose (a new mail), search, Agenda and Contacts land with their own modules.
            onCompose = {},
            onSearch = {},
            onTab = { tab -> if (tab == MainTab.Settings) navController.navigate(HomeDestination) { launchSingleTop = true } },
        )
        mailReadGraph(
            onBack = { navController.popBackStack() },
            onCompose = { mode, messageId -> navController.navigate(ComposePlaceholderDestination(mode.name, messageId)) },
        )
        composable<ComposePlaceholderDestination> { ComposePlaceholderScreen(onBack = { navController.popBackStack() }) }
        composable<HomeDestination> {
            val session = (auth as? AuthState.SignedIn)?.session
            HomeScreen(username = session?.username.orEmpty(), server = session?.serverUrl.orEmpty(), onSignOut = app::signOut)
        }
    }
}
