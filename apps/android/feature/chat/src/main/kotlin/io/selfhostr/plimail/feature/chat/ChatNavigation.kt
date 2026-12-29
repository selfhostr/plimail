package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import androidx.navigation.toRoute
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MessagerieDecorations
import io.selfhostr.plimail.feature.rooms.messagerieComposable
import io.selfhostr.plimail.feature.rooms.navigateToCall
import io.selfhostr.plimail.feature.rooms.navigateToRoomEdit
import kotlinx.serialization.Serializable
import javax.inject.Inject

/** The Messagerie tab: the list of conversations, a conversation, and the choice of someone to write to or of people for a group. */
@Serializable
data object ChatGraph

@Serializable
data object ChatListDestination

/**
 * [name] and [kind] (`team` or `direct`) come from the list, so the title shows before the first page arrives; a
 * notification knows the name only, [kind] is then empty and the conversation says it.
 */
@Serializable
data class ChatThreadDestination(val id: String, val name: String, val kind: String, val posts: Boolean = false)

/** One post of a posts channel with its replies (its [postId]); the channel's posts are [ChatThreadDestination] with `posts`. */
@Serializable
data class ChatPostDestination(val id: String, val name: String, val postId: String, val edit: Boolean = false)

/** A group's page (its members, and for its creator or an admin the controls): [name] shows until the server answers. */
@Serializable
data class GroupInfoDestination(val id: String, val name: String)

@Serializable
data object NewDirectDestination

@Serializable
data object NewGroupDestination

/**
 * What counts for the Messagerie tab's badge, read once the app is open: the server's `unreadTotal` of `chat.me`. A
 * server without a chat, or a user in no organisation, says 0.
 */
class ChatBadge @Inject internal constructor(private val repository: ChatRepository) {
    suspend fun unreadTotal(): Int = repository.me().unreadTotal
}

/** The key under which a group's new name travels to the thread that opened its page. */
internal const val RENAMED_KEY = "renamed"

/** [onTab]: the bottom bar of the list, handled by the app. */
fun NavGraphBuilder.chatGraph(navController: NavController, onTab: (MainTab) -> Unit = {}) {
    navigation<ChatGraph>(startDestination = ChatListDestination) {
        messagerieComposable<ChatListDestination> {
            ChatListRoute(
                onOpen = { navController.navigate(ChatThreadDestination(it.id, it.name, it.kind, it.posts)) },
                onNew = { navController.navigate(NewDirectDestination) { launchSingleTop = true } },
                onNewGroup = { navController.navigate(NewGroupDestination) { launchSingleTop = true } },
                onManage = { navController.navigate(GroupInfoDestination(it.id, it.name)) { launchSingleTop = true } },
                onTab = onTab,
                onOpenRoom = { navController.navigateToCall(it) },
                onNewRoom = { navController.navigateToRoomEdit(null) },
                onEditRoom = { navController.navigateToRoomEdit(it) },
            )
        }
        messagerieComposable<ChatPostDestination> {
            ChatThreadRoute(
                onBack = { navController.popBackStack() },
                onGroupInfo = {},
            )
        }
        messagerieComposable<ChatThreadDestination> {
            ChatThreadRoute(
                onBack = { navController.popBackStack() },
                onOpenPost = { postId ->
                    val here = navController.currentBackStackEntry?.toRoute<ChatThreadDestination>()
                    if (here != null) navController.navigate(ChatPostDestination(here.id, here.name, postId))
                },
                onEditPost = { postId ->
                    val here = navController.currentBackStackEntry?.toRoute<ChatThreadDestination>()
                    if (here != null) navController.navigate(ChatPostDestination(here.id, here.name, postId, edit = true))
                },
                // A conversation opened from a notification that is a posts channel: its posts take the thread's place.
                onSwitchToPosts = {
                    val here = navController.currentBackStackEntry?.toRoute<ChatThreadDestination>()
                    if (here != null) {
                        navController.navigate(ChatThreadDestination(here.id, here.name, KIND_TEAM, posts = true)) {
                            popUpTo<ChatThreadDestination> { inclusive = true }
                        }
                    }
                },
                onOpenBotChannel = { navController.navigate(ChatThreadDestination(it.id, it.name, KIND_TEAM)) },
                onGroupInfo = { name ->
                    val id = navController.currentBackStackEntry?.toRoute<ChatThreadDestination>()?.id
                    if (id != null) navController.navigate(GroupInfoDestination(id, name)) { launchSingleTop = true }
                },
            )
        }
        messagerieComposable<GroupInfoDestination> {
            GroupInfoRoute(
                onBack = { navController.popBackStack() },
                // The thread underneath takes the new name when the page closes.
                onRenamed = { navController.previousBackStackEntry?.savedStateHandle?.set(RENAMED_KEY, it) },
                // The group is gone, and its conversation with it: back to the list.
                onDeleted = {
                    // Opened from a notification over a share: there is no list under it, only the conversation to leave.
                    if (!navController.popBackStack<ChatListDestination>(inclusive = false)) navController.popBackStack<ChatThreadDestination>(inclusive = true)
                },
            )
        }
        messagerieComposable<NewGroupDestination> {
            NewGroupRoute(
                onClose = { navController.popBackStack() },
                // The group is its own conversation; back from it lands on the list.
                onCreated = {
                    navController.navigate(ChatThreadDestination(it.id, it.name, KIND_TEAM)) {
                        popUpTo<NewGroupDestination> { inclusive = true }
                    }
                },
            )
        }
        messagerieComposable<NewDirectDestination> {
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

/** Profil: the user's photo, name and status, then Réglages and Contacts. Opened from the avatar of any tab's header. */
/** [chatPhoto]: opened from Messagerie, where the photo shows and can be changed; any other tab draws the initial. */
@Serializable
data class ProfileDestination(val chatPhoto: Boolean = false)

/**
 * The Profil screen, pushed over whatever tab it was opened from. [viewModel] is the app's one [MyProfileViewModel],
 * which the header buttons read too; Réglages is the app's screen ([versionName]: the app's).
 */
fun NavGraphBuilder.profileGraph(
    navController: NavController,
    viewModel: MyProfileViewModel,
    versionName: String,
    onOpenSettings: () -> Unit,
) {
    composable<ProfileDestination> { entry ->
        val chatPhoto = entry.toRoute<ProfileDestination>().chatPhoto
        val route = @Composable {
            ProfileRoute(viewModel, versionName, onBack = { navController.popBackStack() }, onOpenSettings = onOpenSettings, chatPhoto = chatPhoto)
        }
        // Reached from Messagerie: the decoration shows (and can be picked). From any other tab, none.
        if (chatPhoto) MessagerieDecorations(route) else route()
    }
}
