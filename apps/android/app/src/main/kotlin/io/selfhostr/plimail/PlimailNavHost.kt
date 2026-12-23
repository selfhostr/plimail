package io.selfhostr.plimail

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.saveable.rememberSaveable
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
import androidx.navigation.toRoute
import androidx.navigation.NavController
import androidx.navigation.NavDestination.Companion.hierarchy
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.feature.rooms.CallBarHost
import io.selfhostr.plimail.feature.rooms.CallDestination
import io.selfhostr.plimail.feature.rooms.ShareViewDestination
import io.selfhostr.plimail.feature.rooms.navigateToCall
import io.selfhostr.plimail.feature.rooms.rememberCallActive
import io.selfhostr.plimail.feature.rooms.rememberCallTarget
import io.selfhostr.plimail.feature.rooms.roomsGraph
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.statusBars
import androidx.navigation.compose.currentBackStackEntryAsState
import io.selfhostr.plimail.core.ui.LocalTimeFormat
import io.selfhostr.plimail.feature.compose.ComposeMode
import io.selfhostr.plimail.feature.compose.composeGraph
import io.selfhostr.plimail.feature.compose.navigateToCompose
import io.selfhostr.plimail.feature.compose.ComposeDestination
import io.selfhostr.plimail.core.designsystem.LocalAssistantAvailable
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.ShellChrome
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
import io.selfhostr.plimail.feature.chat.ShareDestination
import io.selfhostr.plimail.feature.chat.ShareOutboxHost
import io.selfhostr.plimail.feature.chat.SharePendingBanner
import io.selfhostr.plimail.feature.chat.rememberSharesPending
import io.selfhostr.plimail.feature.chat.shareGraph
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
    badges: ShellBadgesViewModel = hiltViewModel(),
    profile: MyProfileViewModel = hiltViewModel(),
) {
    val auth by app.auth.collectAsStateWithLifecycle()
    val navController = rememberNavController()
    val signedIn = auth is AuthState.SignedIn
    val start: Any = if (signedIn) MailGraph else LoginGraph

    // Only a real change of side moves the stack. The effect also runs again after a rotation or a new composition, with
    // the user on the call screen or anywhere else: that must never send them back to the mail.
    var shownSide by rememberSaveable { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(signedIn) {
        val previous = shownSide
        shownSide = signedIn
        if (previous == signedIn) return@LaunchedEffect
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
            navController.openThread(ChatThreadDestination(chat.id, chat.name, ""))
        }
        app.chatOpened()
    }

    // A mailto: link: the composer once the app is signed in, unlocked and no draft is open (never replacing one).
    val pendingMailto by app.pendingMailto.collectAsStateWithLifecycle()
    val locked by app.locked.collectAsStateWithLifecycle()
    val composerOpen = navController.currentBackStackEntryAsState().value?.destination?.hasRoute(ComposeDestination::class) == true
    LaunchedEffect(pendingMailto, signedIn, locked, composerOpen) {
        val link = pendingMailto ?: return@LaunchedEffect
        if (!canDeliverMailto(signedIn, locked, composerOpen)) return@LaunchedEffect
        app.mailtoOpened()
        navController.navigateToCompose(link)
    }

    // What another app shared: its screen, over whatever is open (a draft under it stays as it is).
    val pendingShares by app.pendingShares.collectAsStateWithLifecycle()
    LaunchedEffect(pendingShares, signedIn, locked) {
        val id = pendingShares.firstOrNull() ?: return@LaunchedEffect
        if (!canDeliverShare(signedIn, locked)) return@LaunchedEffect
        if (app.takeShare(id)) navController.navigate(ShareDestination(id))
    }

    // A tapped agenda widget: the Agenda tab.
    val openingAgenda by app.openAgenda.collectAsStateWithLifecycle()
    LaunchedEffect(openingAgenda, signedIn) {
        if (!openingAgenda) return@LaunchedEffect
        if (signedIn) onTab(MainTab.Agenda)
        app.agendaOpened()
    }

    // A tapped call notification: the call screen of the room the user is in.
    val openingCall by app.openCall.collectAsStateWithLifecycle()
    val callTarget = rememberCallTarget()
    LaunchedEffect(openingCall, signedIn) {
        if (!openingCall) return@LaunchedEffect
        if (signedIn) callTarget()?.let { navController.navigateToCall(it) }
        app.callOpened()
    }

    val timeFormat by app.timeFormat.collectAsStateWithLifecycle()
    CompositionLocalProvider(
        LocalShellChrome provides chrome,
        LocalTimeFormat provides timeFormat,
        LocalProfileEntry provides profileEntry.takeIf { signedIn },
        LocalAssistantAvailable provides assistantReady) {
        // The call bar over every screen but the call's own; the screens start below it, which took the status bar.
        val destination = navController.currentBackStackEntryAsState().value?.destination
        val onCallScreen = destination?.hasRoute(CallDestination::class) == true || destination?.hasRoute(ShareViewDestination::class) == true
        val callBar = signedIn && rememberCallActive() && !onCallScreen
        Column(Modifier.fillMaxSize()) {
        if (signedIn) CallBarHost(hidden = onCallScreen, onOpen = { navController.navigateToCall(it) })
        // Under the call bar, what was shared: on its way to a conversation, or waiting for the sign-in.
        val waitsForSignIn = auth is AuthState.SignedOut && pendingShares.isNotEmpty()
        val shareBar = waitsForSignIn || (signedIn && rememberSharesPending())
        Box(if (callBar) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier) {
            if (waitsForSignIn) SharePendingBanner() else if (signedIn) ShareOutboxHost()
        }
        Box(Modifier.weight(1f).then(if (callBar || shareBar) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) {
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
            contactsGraph(navController, onTab = onTab)
            chatGraph(navController, onTab = onTab)
            shareGraph(
                navController,
                // A new composer over the open one, if any: that draft is found again under it.
                onMail = { id ->
                    navController.navigate(ComposeDestination(sharedId = id)) { popUpTo<ShareDestination> { inclusive = true } }
                },
                onSent = { chat ->
                    navController.popBackStack<ShareDestination>(inclusive = true)
                    // Changing tab would close a draft being written: then only the bar above says how the share goes.
                    val writing = runCatching { navController.getBackStackEntry<ComposeDestination>() }.isSuccess
                    if (!writing) {
                        onTab(MainTab.Chat)
                        if (chat != null) navController.navigate(chat) { launchSingleTop = true }
                    }
                },
            )
            // Réglages opens from Profil, which the avatar of every tab leads to.
            profileGraph(
                navController,
                viewModel = profile,
                versionName = BuildConfig.VERSION_NAME,
                onOpenSettings = { navController.navigate(SettingsGraph) { launchSingleTop = true } },
            )
            settingsGraph(
                navController,
                onScanQr = { navController.navigate(QrScanDestination) },
            )
            roomsGraph(navController)
            assistantGraph(onBack = { navController.popBackStack() }, onOpenMessage = { navController.navigateToRead(it) })
            mailReadGraph(
                onBack = { navController.popBackStack() },
                // The reader's modes have the same names as the composer's.
                onCompose = { mode, messageId, text -> navController.navigateToCompose(ComposeMode.valueOf(mode.name), messageId, text) },
            )
        }
        }
        }
    }
}

/**
 * Opens a conversation from outside the Messagerie. Never `launchSingleTop`: with another conversation on top it reuses
 * that screen and its view model, which keep the first conversation, so a reply would go to the wrong people. The open
 * one stays below, with what was being typed; nothing moves when it is already the one asked for.
 */
internal fun NavController.openThread(target: ChatThreadDestination) {
    val open = currentBackStackEntry?.takeIf { it.destination.hasRoute(ChatThreadDestination::class) }?.toRoute<ChatThreadDestination>()
    if (open != null && open.id == target.id) return
    navigate(target)
}
