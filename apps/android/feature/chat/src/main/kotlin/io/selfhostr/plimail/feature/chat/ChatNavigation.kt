package io.selfhostr.plimail.feature.chat

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import io.selfhostr.plimail.core.designsystem.MainTab
import kotlinx.serialization.Serializable

/** The Messagerie tab: the list of conversations, a conversation, and the choice of someone to write to. */
@Serializable
data object ChatGraph

@Serializable
data object ChatListDestination

/** [name] and [kind] (`team` or `direct`) come from the list, so the title shows before the first page arrives. */
@Serializable
data class ChatThreadDestination(val id: String, val name: String, val kind: String)

@Serializable
data object NewDirectDestination

/** [onTab]: the bottom bar of the list, handled by the app. */
fun NavGraphBuilder.chatGraph(navController: NavController, onTab: (MainTab) -> Unit = {}) {
    navigation<ChatGraph>(startDestination = ChatListDestination) {
        composable<ChatListDestination> {
            ChatListRoute(
                onOpen = { navController.navigate(ChatThreadDestination(it.id, it.name, it.kind)) },
                onNew = { navController.navigate(NewDirectDestination) { launchSingleTop = true } },
                onTab = onTab,
            )
        }
        composable<ChatThreadDestination> { ChatThreadRoute(onBack = { navController.popBackStack() }) }
        composable<NewDirectDestination> {
            NewDirectRoute(
                onClose = { navController.popBackStack() },
                // The new screen gives way to the conversation: back from it lands on the list.
                onOpened = {
                    navController.navigate(ChatThreadDestination(it.id, it.name, it.kind)) {
                        popUpTo<NewDirectDestination> { inclusive = true }
                    }
                },
            )
        }
    }
}
