package io.selfhostr.plimail.feature.contacts

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import kotlinx.serialization.Serializable

/** The contacts tab (docs/design/mobile/Contacts.dc.html): list, detail, new and edit. */
@Serializable
data object ContactsGraph

@Serializable
data object ContactsListDestination

/** [source] is `local` (the server's contacts) or an address book id; see [ContactSource.key]. */
@Serializable
data class ContactDetailDestination(val source: String, val id: String)

/** [id] null: a new contact in [source]. */
@Serializable
data class ContactEditDestination(val source: String, val id: String? = null)

fun NavGraphBuilder.contactsGraph(navController: NavController) {
    navigation<ContactsGraph>(startDestination = ContactsListDestination) {
        composable<ContactsListDestination> {
            ContactsListRoute(
                onOpen = { navController.navigate(ContactDetailDestination(it.source.key, it.id)) },
                onCreate = { navController.navigate(ContactEditDestination(it.key)) },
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
