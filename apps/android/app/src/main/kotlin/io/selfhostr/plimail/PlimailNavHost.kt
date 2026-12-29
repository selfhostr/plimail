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
import androidx.compose.ui.platform.LocalContext
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.NavDestination.Companion.hasRoute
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
import io.selfhostr.plimail.feature.compose.unsubscribeMail
import io.selfhostr.plimail.feature.compose.navigateToCompose
import io.selfhostr.plimail.feature.compose.navigateToScheduled
import io.selfhostr.plimail.feature.compose.ComposeDestination
import io.selfhostr.plimail.core.designsystem.LocalAssistantAvailable
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.ShellChrome
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MessagerieDecorations
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.assistant.AssistantGate
import io.selfhostr.plimail.feature.assistant.assistantGraph
import io.selfhostr.plimail.feature.agenda.agendaGraph
import io.selfhostr.plimail.feature.chat.ChatGraph
import io.selfhostr.plimail.feature.chat.ChatThreadDestination
import io.selfhostr.plimail.feature.chat.MyProfileViewModel
import io.selfhostr.plimail.feature.chat.ProfileDestination
import io.selfhostr.plimail.feature.chat.ShareDestination
import io.selfhostr.plimail.feature.chat.ShareWork
import io.selfhostr.plimail.feature.chat.ShareOutboxHost
import io.selfhostr.plimail.feature.chat.SharePendingBanner
import io.selfhostr.plimail.feature.chat.rememberSharesPending
import io.selfhostr.plimail.feature.chat.shareGraph
import io.selfhostr.plimail.feature.chat.chatGraph
import io.selfhostr.plimail.feature.chat.profileGraph
import io.selfhostr.plimail.feature.chat.rememberProfileEntry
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
        if (previous != null) navController.forgetTabs()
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

    // « Rouvrir » on the notice of a send that did not go through: the composer with the whole message.
    val reopen: ReopenViewModel = hiltViewModel()
    LaunchedEffect(reopen, signedIn) {
        reopen.drafts.collect { if (signedIn) navController.navigateToCompose(it) }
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
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(signedIn, lifecycle) {
        if (signedIn) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { badges.follow() }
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
        navController.openTab(tab, app::reopenShares)
    }

    // A tapped chat notification: the Messagerie tab, then the conversation (back lands on the list).
    val openingChat by app.openChat.collectAsStateWithLifecycle()
    LaunchedEffect(openingChat, signedIn) {
        val chat = openingChat ?: return@LaunchedEffect
        if (signedIn) {
            chrome.scrolledDown = false
            navController.openChat(ChatThreadDestination(chat.id, chat.name, ""), app::reopenShares)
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

    // A message that was being written when the app ended opens again, over the inbox, once nothing else is asked for.
    val atInbox = navController.currentBackStackEntryAsState().value?.destination?.hasRoute(InboxDestination::class) == true
    val asked = pendingMailto != null || opening != null
    LaunchedEffect(signedIn, locked, atInbox, asked) {
        if (!signedIn || locked || !atInbox || asked) return@LaunchedEffect
        reopen.nextKept()?.let { navController.navigate(ComposeDestination(localId = it)) }
    }

    // What another app shared: its screen, over whatever is open (a draft under it stays as it is), one at a time.
    val context = LocalContext.current
    val pendingShares by app.pendingShares.collectAsStateWithLifecycle()
    val top = navController.currentBackStackEntryAsState().value?.id
    LaunchedEffect(pendingShares, signedIn, locked, top) {
        val id = pendingShares.firstOrNull() ?: return@LaunchedEffect
        if (!canDeliverShare(signedIn, locked) || !navController.canOpenShare()) return@LaunchedEffect
        if (app.takeShare(id)) {
            ShareWork.shown(context, id)
            navController.navigate(ShareDestination(id))
        }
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

    // « Se désabonner » by mail: written in the composer, from the address that receives the newsletter.
    val prepareMail: (String, String, List<String>) -> Unit = { mailto, accountId, recipients ->
        unsubscribeMail(mailto, accountId, recipients)?.let { navController.navigateToCompose(it) }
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
        if (signedIn) MessagerieDecorations { CallBarHost(hidden = onCallScreen, onOpen = { navController.navigateToCall(it) }) }
        // Under the call bar, what was shared: on its way to a conversation, or waiting for the sign-in.
        val waitsForSignIn by app.sharesWait.collectAsStateWithLifecycle()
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
                onScheduled = { navController.navigateToScheduled() },
                onTab = onTab,
                onPrepareMail = prepareMail,
            )
            agendaGraph(onTab = onTab)
            contactsGraph(navController, onTab = onTab)
            chatGraph(navController, onTab = onTab)
            shareGraph(
                navController,
                onMail = navController::shareToMail,
                onSent = { chat ->
                    chrome.scrolledDown = false
                    navController.shareSent(chat, app::reopenShares)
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
                onPrepareMail = prepareMail,
                // The reader's modes have the same names as the composer's.
                onCompose = { mode, messageId, text -> navController.navigateToCompose(ComposeMode.valueOf(mode.name), messageId, text) },
            )
        }
        }
        }
    }
}
