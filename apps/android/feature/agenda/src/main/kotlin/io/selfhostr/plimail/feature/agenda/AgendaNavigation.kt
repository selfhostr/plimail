package io.selfhostr.plimail.feature.agenda

import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import kotlinx.serialization.Serializable

/** The agenda tab (docs/design/mobile/Agenda.dc.html). Detail and editor are shown over it, in the same route. */
@Serializable
data object AgendaDestination

fun NavGraphBuilder.agendaGraph() {
    composable<AgendaDestination> { AgendaRoute() }
}
