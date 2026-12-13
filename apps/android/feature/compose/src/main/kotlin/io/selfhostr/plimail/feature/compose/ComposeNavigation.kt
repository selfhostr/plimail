package io.selfhostr.plimail.feature.compose

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import kotlinx.serialization.Serializable

/**
 * The composer. [mode] is a [ComposeMode] (`new`, `reply`, `replyAll`, `forward`); [sourceId] the id of the
 * message replied to or forwarded (`mail.getMessage`), null for a new message. [initialText] is a text to open the
 * body with (the reply the assistant wrote).
 */
@Serializable
data class ComposeDestination(val mode: String = ComposeMode.New.arg, val sourceId: String? = null, val initialText: String? = null)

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
            onClose = { navController.popBackStack() },
        )
    }
}
