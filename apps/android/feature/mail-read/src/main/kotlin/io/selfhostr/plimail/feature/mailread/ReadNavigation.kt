package io.selfhostr.plimail.feature.mailread

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import kotlinx.serialization.Serializable

/**
 * The reader of one message (the mobile mockup Read). [threadId] is the thread key of the threaded
 * list (`thread_id`): when set, the other messages of the conversation are listed with it, folded, and archiving
 * or deleting acts on the whole conversation. [unified]: opened from the unified inbox, whose conversations
 * span every account.
 */
@Serializable
data class ReadDestination(val messageId: String, val threadId: String? = null, val unified: Boolean = false)

/** What the composer is opened for, from the reader's actions. */
enum class ComposeMode { Reply, ReplyAll, Forward }

fun NavController.navigateToRead(messageId: String, threadId: String? = null, unified: Boolean = false) =
    navigate(ReadDestination(messageId, threadId, unified))

/**
 * [onBack] leaves the reader (back, or once the message was archived, deleted or moved); [onCompose] opens
 * the composer on the message, with a text to start from when the assistant wrote the reply.
 */
fun NavGraphBuilder.mailReadGraph(
    onBack: () -> Unit,
    onCompose: (ComposeMode, String, String?) -> Unit,
    onPrepareMail: (mailto: String, accountId: String, recipients: List<String>) -> Unit = { _, _, _ -> },
) {
    composable<ReadDestination> { ReadRoute(onBack = onBack, onCompose = onCompose, onPrepareMail = onPrepareMail) }
}
