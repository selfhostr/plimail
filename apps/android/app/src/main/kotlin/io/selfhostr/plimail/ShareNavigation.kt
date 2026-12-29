package io.selfhostr.plimail

import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.toRoute
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.feature.agenda.AgendaDestination
import io.selfhostr.plimail.feature.chat.ChatGraph
import io.selfhostr.plimail.core.ui.ChatFocus
import io.selfhostr.plimail.feature.chat.ChatThreadDestination
import io.selfhostr.plimail.feature.chat.ShareDestination
import io.selfhostr.plimail.feature.compose.ComposeDestination
import io.selfhostr.plimail.feature.contacts.ContactsGraph
import io.selfhostr.plimail.feature.maillist.InboxDestination
import io.selfhostr.plimail.feature.maillist.MailGraph

// How the app moves between its tabs, its conversations and the screens of what other apps shared. Those sit over the
// tabs, and changing tab takes away what is over the inbox: a share must neither vanish with it nor open twice.

/** The inbox stays at the bottom: a tab replaces what is above it, its own screens kept for a return to that tab. */
private fun NavController.showTab(tab: MainTab) {
    val target: Any = when (tab) {
        MainTab.Mail -> {
            if (!popBackStack<InboxDestination>(inclusive = false)) navigate(MailGraph)
            return
        }
        MainTab.Agenda -> AgendaDestination
        MainTab.Contacts -> ContactsGraph
        MainTab.Chat -> ChatGraph
    }
    navigate(target) {
        popUpTo<InboxDestination> { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}

/**
 * Another person, or nobody: the tabs kept for a return go with their screens. The next person would find the last one's
 * events there, and a form of theirs to save in their own account.
 */
internal fun NavController.forgetTabs() {
    clearBackStack<AgendaDestination>()
    clearBackStack<ContactsGraph>()
    clearBackStack<ChatGraph>()
}

/** Shows [tab]. [onUnfinished] gets the shares whose screen, or whose mail, had to close for it: they are to open again. */
internal fun NavController.openTab(tab: MainTab, onUnfinished: (List<String>) -> Unit) {
    val closed = closeShares()
    showTab(tab)
    if (closed.isNotEmpty()) onUnfinished(closed)
}

/** Closes the share screens and the mails begun from a share, the top one first; answers their items. */
private fun NavController.closeShares(): List<String> = buildList {
    while (true) {
        val share = entry { getBackStackEntry<ShareDestination>() }
        if (share != null) {
            add(share.toRoute<ShareDestination>().id)
            popBackStack<ShareDestination>(inclusive = true)
            continue
        }
        add(sharedMail() ?: break)
        popBackStack<ComposeDestination>(inclusive = true)
    }
}

/** The share the open composer began from, or null. */
private fun NavController.sharedMail(): String? = entry { getBackStackEntry<ComposeDestination>() }?.toRoute<ComposeDestination>()?.sharedId

private fun entry(find: () -> NavBackStackEntry): NavBackStackEntry? = try {
    find()
} catch (_: IllegalArgumentException) {
    null
}

/** A tapped chat notification: the Messagerie tab and the conversation; over a share not finished, which back returns to. */
internal fun NavController.openChat(target: ChatThreadDestination, onUnfinished: (List<String>) -> Unit) {
    val sharing = entry { getBackStackEntry<ShareDestination>() } != null || sharedMail() != null
    if (!sharing) openTab(MainTab.Chat, onUnfinished)
    openThread(target)
}

/** Whether a share screen can open: one at a time, the next waits for the user to be done with it. */
internal fun NavController.canOpenShare(): Boolean = entry { getBackStackEntry<ShareDestination>() } == null

/** The share became a mail: a new composer over the open one, if any (that draft is found again under it). */
internal fun NavController.shareToMail(id: String) =
    navigate(ComposeDestination(sharedId = id)) { popUpTo<ShareDestination> { inclusive = true } }

/**
 * The share is on its way: its conversation shows. Not over a draft being written, which changing tab would close: then
 * only the bar over the app says how the share goes.
 */
internal fun NavController.shareSent(chat: ChatThreadDestination?, onUnfinished: (List<String>) -> Unit) {
    popBackStack<ShareDestination>(inclusive = true)
    if (entry { getBackStackEntry<ComposeDestination>() } != null) return
    openTab(MainTab.Chat, onUnfinished)
    if (chat != null) openThread(chat)
}

/**
 * Opens a conversation from outside the Messagerie. Never `launchSingleTop`: with another conversation on top it reuses
 * that screen and its view model, which keep the first conversation, so a reply would go to the wrong people. The open
 * one stays below, with what was being typed; when it is already the one asked for it stays, and is told (a posts channel
 * then shows its newest post).
 */
internal fun NavController.openThread(target: ChatThreadDestination) {
    val open = currentBackStackEntry?.takeIf { it.destination.hasRoute(ChatThreadDestination::class) }?.toRoute<ChatThreadDestination>()
    if (open != null && open.id == target.id) return ChatFocus.enteredAgain(target.id)
    navigate(target)
}
