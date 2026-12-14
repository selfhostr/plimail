package io.selfhostr.plimail.feature.agenda

import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import io.selfhostr.plimail.core.designsystem.MainTab
import kotlinx.serialization.Serializable

/** The agenda tab (the mobile mockup Agenda). Detail and editor are shown over it, in the same route. */
@Serializable
data object AgendaDestination

/** [onTab]: the bottom bar, handled by the app. */
fun NavGraphBuilder.agendaGraph(onTab: (MainTab) -> Unit) {
    composable<AgendaDestination> { AgendaRoute(onTab) }
}
