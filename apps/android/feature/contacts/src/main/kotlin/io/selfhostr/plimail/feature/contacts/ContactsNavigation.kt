package io.selfhostr.plimail.feature.contacts

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import io.selfhostr.plimail.core.designsystem.MainTab
import kotlinx.serialization.Serializable

/** The contacts tab (the mobile mockup Contacts): list, detail, new and edit. */
@Serializable
data object ContactsGraph

@Serializable
data object ContactsListDestination

/** [source] is `local` (the server's contacts) or an address book id; see [ContactSource.key]. */
@Serializable
data class ContactDetailDestination(val source: String, val id: String)

/** [id] null: a new contact in [source]; [move]: one whose move to another address book did not end, opened again. */
@Serializable
data class ContactEditDestination(val source: String, val id: String? = null, val move: String? = null)

/** [onTab]: the bottom bar of the list, handled by the app. */
fun NavGraphBuilder.contactsGraph(navController: NavController, onTab: (MainTab) -> Unit = {}) {
    navigation<ContactsGraph>(startDestination = ContactsListDestination) {
        composable<ContactsListDestination> {
            ContactsListRoute(
                onOpen = { navController.navigate(ContactDetailDestination(it.source.key, it.id)) },
                onCreate = { navController.navigate(ContactEditDestination(it.key)) },
                onReopen = { navController.navigate(ContactEditDestination(ContactSource.LOCAL_KEY, move = it)) { launchSingleTop = true } },
                onTab = onTab,
            )
        }
        composable<ContactDetailDestination> {
            ContactDetailRoute(
                onBack = { navController.popBackStack() },
                onEdit = { navController.navigate(ContactEditDestination(it.source.key, it.id)) },
            )
        }
        composable<ContactEditDestination> { ContactEditRoute(onDone = { navController.popBackStack() }) }
    }
}
