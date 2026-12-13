package io.selfhostr.plimail.feature.assistant

import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import io.selfhostr.plimail.core.designsystem.MainTab
import kotlinx.serialization.Serializable

/** The assistant's tab: the chat with the option to search the user's mail, and its history. */
@Serializable
data object AssistantDestination

/** [onOpenMessage] opens a mail the assistant found, in the reader. */
fun NavGraphBuilder.assistantGraph(onTab: (MainTab) -> Unit, onOpenMessage: (String) -> Unit) {
    composable<AssistantDestination> { AssistantRoute(onTab = onTab, onOpenMessage = onOpenMessage) }
}
