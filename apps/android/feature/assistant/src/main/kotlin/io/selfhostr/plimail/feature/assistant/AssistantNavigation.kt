package io.selfhostr.plimail.feature.assistant

import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import kotlinx.serialization.Serializable

/** The assistant's page (no longer a tab, as on iOS): the chat with the option to search the user's mail, and its history. */
@Serializable
data object AssistantDestination

/** [onOpenMessage] opens a mail the assistant found, in the reader. */
fun NavGraphBuilder.assistantGraph(onBack: () -> Unit, onOpenMessage: (String) -> Unit) {
    composable<AssistantDestination> { AssistantRoute(onBack = onBack, onOpenMessage = onOpenMessage) }
}
