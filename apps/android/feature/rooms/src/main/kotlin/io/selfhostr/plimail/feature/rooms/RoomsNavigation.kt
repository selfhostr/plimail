package io.selfhostr.plimail.feature.rooms

import androidx.compose.animation.AnimatedContentScope
import androidx.compose.runtime.Composable
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import io.selfhostr.plimail.core.designsystem.MessagerieDecorations
import kotlinx.serialization.Serializable

/** The call screen of a room: joins it when the user asked for it ([navigateToCall]), unless they are in it already. */
@Serializable
data class CallDestination(val roomId: String, val roomName: String)

/** A shared screen, big. */
@Serializable
data class ShareViewDestination(val shareId: String)

/** The dialog of a room: [roomId] null creates one. */
@Serializable
data class RoomEditDestination(val roomId: String? = null)

/**
 * The call screen the user asked for: its entry in the back stack, kept in memory only. Nothing that merely puts a
 * [CallDestination] on the stack can write it, so such a screen asks before it joins.
 */
internal object CallAsked {
    private var entryId: String? = null

    fun by(entry: NavBackStackEntry?) {
        entryId = entry?.takeIf { it.destination.hasRoute<CallDestination>() }?.id
    }

    fun isBy(entry: NavBackStackEntry): Boolean = entry.id == entryId
}

/** The user's tap on [room]: opens the call screen, which joins, keeping the call if it is that room's already. */
fun NavController.navigateToCall(room: RoomRef) = openCall(CallDestination(room.id, room.name))

/** The user's tap on the call bar or on the notification of the call. */
fun NavController.navigateToCall(target: CallBarTarget) = openCall(CallDestination(target.roomId, target.roomName))

private fun NavController.openCall(call: CallDestination) {
    navigate(call) { launchSingleTop = true }
    CallAsked.by(currentBackStackEntry)
}

fun NavController.navigateToRoomEdit(roomId: String?) {
    navigate(RoomEditDestination(roomId)) { launchSingleTop = true }
}

/**
 * A destination of the Messagerie (or of a call): the decoration around the photos shows there and nowhere else, so the
 * app's source of decorations is handed to these screens only.
 */
inline fun <reified T : Any> NavGraphBuilder.messagerieComposable(
    noinline content: @Composable AnimatedContentScope.(NavBackStackEntry) -> Unit,
) = composable<T> { entry -> MessagerieDecorations { content(entry) } }

/** The screens of the voice rooms. The list's section and the call bar are composed by the chat list and the app. */
fun NavGraphBuilder.roomsGraph(navController: NavController) {
    messagerieComposable<CallDestination> { entry ->
        val route = entry.toRoute<CallDestination>()
        CallRoute(
            roomId = route.roomId,
            roomName = route.roomName,
            asked = CallAsked.isBy(entry),
            onBack = { navController.popBackStack() },
            // Closing pops the call screen itself: a revoked session may already have popped to the login.
            onClose = { navController.popBackStack<CallDestination>(inclusive = true) },
            onOpenShare = { navController.navigate(ShareViewDestination(it)) { launchSingleTop = true } },
            onEditRoom = { navController.navigateToRoomEdit(it) },
        )
    }
    messagerieComposable<ShareViewDestination> { entry ->
        ShareViewerRoute(shareId = entry.toRoute<ShareViewDestination>().shareId, onBack = { navController.popBackStack() })
    }
    messagerieComposable<RoomEditDestination> {
        RoomEditRoute(onClose = { navController.popBackStack() })
    }
}
