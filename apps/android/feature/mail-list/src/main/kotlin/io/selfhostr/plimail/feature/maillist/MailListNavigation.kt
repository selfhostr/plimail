package io.selfhostr.plimail.feature.maillist

import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.designsystem.MainTab
import kotlinx.serialization.Serializable
import java.time.ZonedDateTime

/** The signed-in start: the mail list, and the mailboxes it opens. */
@Serializable
data object MailGraph

@Serializable
data object InboxDestination

@Serializable
data object MailboxesDestination

/**
 * The mail list graph. The screens it does not own yet (the reader, compose, search, the other tabs) are
 * the app's callbacks.
 */
fun NavGraphBuilder.mailListGraph(
    navController: NavController,
    onOpenMessage: (OpenMessage) -> Unit,
    onCompose: () -> Unit,
    onSearch: () -> Unit,
    onTab: (MainTab) -> Unit,
) {
    navigation<MailGraph>(startDestination = InboxDestination) {
        composable<InboxDestination> {
            InboxRoute(
                onOpenMailboxes = { navController.navigate(MailboxesDestination) { launchSingleTop = true } },
                onOpenMessage = onOpenMessage,
                onCompose = onCompose,
                onSearch = onSearch,
                onTab = onTab,
            )
        }
        composable<MailboxesDestination> { MailboxesRoute(onDone = { navController.popBackStack() }) }
    }
}

@Module
@InstallIn(SingletonComponent::class)
object MailListModule {
    @Provides
    fun mailClock(): MailClock = MailClock { ZonedDateTime.now() }
}
