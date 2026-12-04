package io.selfhostr.plimail

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.feature.agenda.AgendaDestination
import io.selfhostr.plimail.feature.agenda.agendaGraph
import io.selfhostr.plimail.feature.contacts.ContactsGraph
import io.selfhostr.plimail.feature.contacts.contactsGraph
import io.selfhostr.plimail.feature.login.LoginGraph
import io.selfhostr.plimail.feature.login.loginGraph
import io.selfhostr.plimail.feature.settings.SettingsGraph
import io.selfhostr.plimail.feature.settings.settingsGraph
import io.selfhostr.plimail.feature.mailread.mailReadGraph
import kotlinx.serialization.Serializable

/** The signed-in start screen, replaced by the mail list graph (`feature/mail`). */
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
    val start: Any = if (signedIn) HomeDestination else LoginGraph

    LaunchedEffect(signedIn) {
        val target: Any = if (signedIn) HomeDestination else LoginGraph
        val current = navController.currentDestination ?: return@LaunchedEffect
        if (current.route?.contains(target::class.qualifiedName.orEmpty()) == true) return@LaunchedEffect
        navController.navigate(target) { popUpTo(navController.graph.id) { inclusive = true } }
    }

    NavHost(navController = navController, startDestination = start) {
        loginGraph(navController)
        agendaGraph()
        contactsGraph(navController)
        settingsGraph(navController, appVersion = BuildConfig.VERSION_NAME)
        mailReadGraph(
            onBack = { navController.popBackStack() },
            onCompose = { mode, messageId -> navController.navigate(ComposePlaceholderDestination(mode.name, messageId)) },
        )
        composable<ComposePlaceholderDestination> { ComposePlaceholderScreen(onBack = { navController.popBackStack() }) }
        composable<HomeDestination> {
            val session = (auth as? AuthState.SignedIn)?.session
            HomeScreen(
                username = session?.username.orEmpty(),
                server = session?.serverUrl.orEmpty(),
                onSignOut = app::signOut,
                onOpenAgenda = { navController.navigate(AgendaDestination) },
                onContacts = { navController.navigate(ContactsGraph) },
                onSettings = { navController.navigate(SettingsGraph) },
            )
        }
    }
}
