package io.selfhostr.plimail

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavDestination.Companion.hierarchy
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.ui.LocalTimeFormat
import io.selfhostr.plimail.feature.compose.ComposeMode
import io.selfhostr.plimail.feature.compose.composeGraph
import io.selfhostr.plimail.feature.compose.navigateToCompose
import io.selfhostr.plimail.core.designsystem.LocalAssistantAvailable
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.ShellChrome
import io.selfhostr.plimail.core.designsystem.LocalTasksTab
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.assistant.AssistantGate
import io.selfhostr.plimail.feature.assistant.assistantGraph
import io.selfhostr.plimail.feature.agenda.AgendaDestination
import io.selfhostr.plimail.feature.agenda.agendaGraph
import io.selfhostr.plimail.feature.chat.ChatGraph
import io.selfhostr.plimail.feature.chat.ChatThreadDestination
import io.selfhostr.plimail.feature.chat.MyProfileViewModel
import io.selfhostr.plimail.feature.chat.ProfileDestination
import io.selfhostr.plimail.feature.chat.chatGraph
import io.selfhostr.plimail.feature.chat.profileGraph
import io.selfhostr.plimail.feature.chat.rememberProfileEntry
import io.selfhostr.plimail.feature.contacts.ContactsGraph
import io.selfhostr.plimail.feature.contacts.contactsGraph
import io.selfhostr.plimail.feature.login.LoginGraph
import io.selfhostr.plimail.feature.login.QrScanDestination
import io.selfhostr.plimail.feature.login.loginGraph
import io.selfhostr.plimail.feature.maillist.InboxDestination
import io.selfhostr.plimail.feature.maillist.MailGraph
import io.selfhostr.plimail.feature.maillist.mailListGraph
import io.selfhostr.plimail.feature.settings.DevicesDestination
import io.selfhostr.plimail.feature.tasks.TasksDestination
import io.selfhostr.plimail.feature.tasks.TasksTabViewModel
import io.selfhostr.plimail.feature.tasks.tasksGraph
import io.selfhostr.plimail.feature.settings.SettingsGraph
import io.selfhostr.plimail.feature.settings.settingsGraph
import io.selfhostr.plimail.feature.mailread.mailReadGraph
import io.selfhostr.plimail.feature.mailread.navigateToRead

/**
 * One NavHost for the app. Each feature module adds its graph with a `NavGraphBuilder.<feature>Graph`
 * extension; the auth state picks the graph: a sign-in or a sign-out clears the back stack.
 */
@Composable
fun PlimailNavHost(
    app: AppViewModel = hiltViewModel(),
    tasksTab: TasksTabViewModel = hiltViewModel(),
    badges: ShellBadgesViewModel = hiltViewModel(),
    profile: MyProfileViewModel = hiltViewModel(),
) {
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

    // The assistant is offered once `ai.getSettings` says it can answer; asked again on each return to the app.
    val gate: AssistantGate = hiltViewModel()
    val assistantReady by gate.ready.collectAsStateWithLifecycle()
    LifecycleResumeEffect(signedIn) {
        if (signedIn) gate.refresh() else gate.reset()
        onPauseOrDispose {}
    }

    // A tapped notification: its message, over the inbox.
    val opening by app.openMessage.collectAsStateWithLifecycle()
    LaunchedEffect(opening, signedIn) {
        val id = opening ?: return@LaunchedEffect
        if (signedIn) navController.navigateToRead(id)
        app.messageOpened()
    }

    // The inbox stays at the bottom of the stack: a tab replaces what is above it (its own screens kept for
    // a return to that tab), so back from any tab lands on the inbox and the stack never grows tab by tab.
    val chrome = remember { ShellChrome() }
    val unread by badges.unread.collectAsStateWithLifecycle()
    val todayEvents by badges.todayEvents.collectAsStateWithLifecycle()
    val chatUnread by badges.chatUnread.collectAsStateWithLifecycle()
    LaunchedEffect(unread, todayEvents, chatUnread) {
        chrome.unread = unread ?: 0
        chrome.todayEvents = todayEvents
        chrome.chat = chatUnread
    }
    LifecycleResumeEffect(signedIn) {
        if (signedIn) badges.refresh()
        onPauseOrDispose {}
    }
    // The user's own profile (name, photo, status), shared by the avatar of every tab's header and the Profil screen;
    // read again at each return to the app, and forgotten at a sign-out.
    LaunchedEffect(signedIn) { if (!signedIn) profile.reset() }
    LifecycleResumeEffect(signedIn) {
        if (signedIn) profile.refresh()
        onPauseOrDispose {}
    }
    val profileEntry = rememberProfileEntry(profile) {
        // The sheet follows the tab it opens from: the chat photo shows (and can change) only from Messagerie.
        val fromChat = navController.currentDestination?.hierarchy?.any { it.hasRoute(ChatGraph::class) } == true
        navController.navigate(ProfileDestination(chatPhoto = fromChat)) { launchSingleTop = true }
    }
    val onTab: (MainTab) -> Unit = { tab ->
        chrome.scrolledDown = false
        val target: Any? = when (tab) {
            MainTab.Mail -> null
            MainTab.Agenda -> AgendaDestination
            MainTab.Tasks -> TasksDestination
            MainTab.Contacts -> ContactsGraph
            MainTab.Chat -> ChatGraph
        }
        if (target == null) {
            if (!navController.popBackStack<InboxDestination>(inclusive = false)) navController.navigate(MailGraph)
        } else {
            navController.navigate(target) {
                popUpTo<InboxDestination> { saveState = true }
                launchSingleTop = true
                restoreState = true
            }
        }
    }

    // A tapped chat notification: the Messagerie tab, then the conversation (back lands on the list).
    val openingChat by app.openChat.collectAsStateWithLifecycle()
    LaunchedEffect(openingChat, signedIn) {
        val chat = openingChat ?: return@LaunchedEffect
        if (signedIn) {
            onTab(MainTab.Chat)
            navController.navigate(ChatThreadDestination(chat.id, chat.name, "")) { launchSingleTop = true }
        }
        app.chatOpened()
    }

    // A tapped agenda widget: the Agenda tab.
    val openingAgenda by app.openAgenda.collectAsStateWithLifecycle()
    LaunchedEffect(openingAgenda, signedIn) {
        if (!openingAgenda) return@LaunchedEffect
        if (signedIn) onTab(MainTab.Agenda)
        app.agendaOpened()
    }

    // Réglages > Tâches on the web: the tab exists only while the user turned tasks on. Asked again on each
    // return to the foreground and after a sign-in; back to the inbox when it goes off under the tab.
    val tasksOn by tasksTab.enabled.collectAsStateWithLifecycle()
    LifecycleEventEffect(Lifecycle.Event.ON_START) { if (signedIn) tasksTab.refresh() }
    LaunchedEffect(signedIn) { if (signedIn) tasksTab.refresh() }
    LaunchedEffect(tasksOn) {
        val current = navController.currentDestination
        if (!tasksOn && current != null && current.hasRoute<TasksDestination>()) onTab(MainTab.Mail)
    }

    val timeFormat by app.timeFormat.collectAsStateWithLifecycle()
    CompositionLocalProvider(
        LocalShellChrome provides chrome,
        LocalTimeFormat provides timeFormat,
        LocalProfileEntry provides profileEntry.takeIf { signedIn },
        LocalAssistantAvailable provides assistantReady, LocalTasksTab provides (tasksOn && signedIn)) {
        NavHost(
            navController = navController,
            startDestination = start,
            // Under the screens the canvas of the app's appearance, not the window's (it follows the system).
            modifier = Modifier.fillMaxSize().background(PlimailTheme.colors.canvas),
            enterTransition = { ScreenTransitions.enter },
            exitTransition = { ScreenTransitions.exit },
            popEnterTransition = { ScreenTransitions.popEnter },
            popExitTransition = { ScreenTransitions.popExit },
        ) {
            loginGraph(
                navController,
                onOpenSessions = {
                    navController.navigate(DevicesDestination(afterRefusal = true)) { popUpTo<QrScanDestination> { inclusive = true } }
                },
            )
            composeGraph(navController)
            mailListGraph(
                navController,
                onOpenMessage = { navController.navigateToRead(it.id, it.threadId, it.unified) },
                onCompose = { navController.navigateToCompose() },
                onTab = onTab,
            )
            agendaGraph(onTab = onTab)
            tasksGraph(onBack = { navController.popBackStack() })
            contactsGraph(navController, onTab = onTab)
            chatGraph(navController, onTab = onTab)
            // Réglages and Contacts open from Profil, which the avatar of every tab leads to.
            profileGraph(
                navController,
                viewModel = profile,
                versionName = BuildConfig.VERSION_NAME,
                onOpenSettings = { navController.navigate(SettingsGraph) { launchSingleTop = true } },
                onOpenContacts = { onTab(MainTab.Contacts) },
            )
            settingsGraph(
                navController,
                onScanQr = { navController.navigate(QrScanDestination) },
                onOpenTasks = { navController.navigate(TasksDestination) },
            )
            assistantGraph(onBack = { navController.popBackStack() }, onOpenMessage = { navController.navigateToRead(it) })
            mailReadGraph(
                onBack = { navController.popBackStack() },
                // The reader's modes have the same names as the composer's.
                onCompose = { mode, messageId, text -> navController.navigateToCompose(ComposeMode.valueOf(mode.name), messageId, text) },
            )
        }
    }
}
