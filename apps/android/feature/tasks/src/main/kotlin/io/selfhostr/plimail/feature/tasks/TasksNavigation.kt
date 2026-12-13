package io.selfhostr.plimail.feature.tasks

import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import io.selfhostr.plimail.core.designsystem.MainTab
import kotlinx.serialization.Serializable

/** The Tâches tab. The editor is shown over it, in the same route. */
@Serializable
data object TasksDestination

/** [onTab]: the bottom bar, handled by the app. */
fun NavGraphBuilder.tasksGraph(onTab: (MainTab) -> Unit) {
    composable<TasksDestination> { TasksRoute(onTab) }
}
