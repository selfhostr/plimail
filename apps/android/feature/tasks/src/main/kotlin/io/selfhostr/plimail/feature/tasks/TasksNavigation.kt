package io.selfhostr.plimail.feature.tasks

import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import kotlinx.serialization.Serializable

/** Tâches, opened from Réglages. The editor is shown over it, in the same route. */
@Serializable
data object TasksDestination

/** [onBack]: back to Réglages, handled by the app. */
fun NavGraphBuilder.tasksGraph(onBack: () -> Unit) {
    composable<TasksDestination> { TasksRoute(onBack) }
}
