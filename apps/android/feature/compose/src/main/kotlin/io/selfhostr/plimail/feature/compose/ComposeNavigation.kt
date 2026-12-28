package io.selfhostr.plimail.feature.compose

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import io.selfhostr.plimail.feature.compose.scheduled.ScheduledRoute
import kotlinx.serialization.Serializable

/**
 * The composer. [mode] is a [ComposeMode] (`new`, `reply`, `replyAll`, `forward`); [sourceId] the id of the
 * message replied to or forwarded (`mail.getMessage`), null for a new message. [initialText] is a text to open the
 * body with (the reply the assistant wrote).
 */
@Serializable
data class ComposeDestination(
    val mode: String = ComposeMode.New.arg,
    val sourceId: String? = null,
    val initialText: String? = null,
    /** A `mailto:` link's addresses, one per line (an address has no line break), and its subject. */
    val to: String? = null,
    val cc: String? = null,
    val bcc: String? = null,
    val subject: String? = null,
    /** The account the message leaves from, and the addresses (one per line) that received what it answers. */
    val fromAccount: String? = null,
    val fromAddresses: String? = null,
    /** What another app shared (an item of the ShareStore): its files, text and subject open the new message. */
    val sharedId: String? = null,
    /** A draft to open as it was saved (a send that failed, brought back): its uid, folder and account. */
    val draftUid: Long? = null,
    val draftFolder: String? = null,
    val draftAccountId: String? = null,
    /** With [draftUid]: what the saved draft cannot tell ([ReopenOptions]). */
    val draftHighPriority: Boolean = false,
    val draftReadReceipt: Boolean = false,
    val draftSendKey: String? = null,
    /** A message this phone kept ([LocalDraftStore]), to take back: it has everything of its own. */
    val localId: String? = null,
)

/** A new message from a `mailto:` link: its addresses and subject fill the fields, its body the text. Nothing is sent. */
fun NavController.navigateToCompose(link: MailtoLink) = navigate(
    ComposeDestination(
        ComposeMode.New.arg,
        initialText = link.body.takeIf { it.isNotBlank() },
        to = link.to.joinToString("\n").takeIf { it.isNotEmpty() },
        cc = link.cc.joinToString("\n").takeIf { it.isNotEmpty() },
        bcc = link.bcc.joinToString("\n").takeIf { it.isNotEmpty() },
        subject = link.subject.takeIf { it.isNotEmpty() },
        fromAccount = link.from?.accountId,
        fromAddresses = link.from?.recipients?.joinToString("\n"),
    ),
)

/** The composer with the message of a held send, whole: the saved draft, or the phone's copy when there is none. */
fun NavController.navigateToCompose(reopen: HeldReopen) = navigate(
    reopen.draft.keptId?.let { ComposeDestination(localId = it) } ?: ComposeDestination(
        ComposeMode.New.arg, draftUid = reopen.draft.uid, draftFolder = reopen.draft.folder, draftAccountId = reopen.draft.accountId,
        draftHighPriority = reopen.options.highPriority, draftReadReceipt = reopen.options.readReceipt,
        draftSendKey = reopen.options.sendKey,
    ),
)

/** The scheduled mails (« Programmés »). */
@Serializable
data object ScheduledDestination

fun NavController.navigateToScheduled() = navigate(ScheduledDestination) { launchSingleTop = true }

/** Opens the composer, e.g. `navController.navigateToCompose(ComposeMode.Reply, message.id)`. */
fun NavController.navigateToCompose(mode: ComposeMode = ComposeMode.New, sourceId: String? = null, initialText: String? = null) =
    navigate(ComposeDestination(mode.arg, sourceId, initialText))

fun NavGraphBuilder.composeGraph(navController: NavController) {
    composable<ComposeDestination> { entry ->
        val destination = entry.toRoute<ComposeDestination>()
        ComposeRoute(
            mode = ComposeMode.of(destination.mode),
            sourceId = destination.sourceId,
            initialText = destination.initialText,
            link = MailtoLink(
                to = destination.to?.lines().orEmpty().filter { it.isNotBlank() },
                cc = destination.cc?.lines().orEmpty().filter { it.isNotBlank() },
                bcc = destination.bcc?.lines().orEmpty().filter { it.isNotBlank() },
                subject = destination.subject.orEmpty(),
                from = destination.fromAccount?.let { SenderHint(it, destination.fromAddresses.orEmpty().lines()) },
            ),
            sharedId = destination.sharedId,
            options = ReopenOptions(destination.draftHighPriority, destination.draftReadReceipt, destination.draftSendKey),
            draft = if (destination.draftUid != null && destination.draftFolder != null && destination.draftAccountId != null) {
                DraftRef(destination.draftUid, destination.draftFolder, destination.draftAccountId)
            } else {
                null
            },
            localId = destination.localId,
            onClose = { navController.popBackStack() },
            onScheduled = { navController.navigateToScheduled() },
        )
    }
    composable<ScheduledDestination> { ScheduledRoute(onBack = { navController.popBackStack() }) }
}
