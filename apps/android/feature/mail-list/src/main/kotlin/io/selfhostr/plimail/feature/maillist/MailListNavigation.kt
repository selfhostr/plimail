package io.selfhostr.plimail.feature.maillist

import android.content.Context
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.navigation
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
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

@Serializable
data object SearchDestination

/**
 * The mail list graph. The screens it does not own yet (the reader, compose, the other tabs) are
 * the app's callbacks.
 */
fun NavGraphBuilder.mailListGraph(
    navController: NavController,
    onOpenMessage: (OpenMessage) -> Unit,
    onCompose: () -> Unit,
    onTab: (MainTab) -> Unit,
    onSettings: () -> Unit,
) {
    navigation<MailGraph>(startDestination = InboxDestination) {
        composable<InboxDestination> {
            InboxRoute(
                onOpenMailboxes = { navController.navigate(MailboxesDestination) { launchSingleTop = true } },
                onOpenMessage = onOpenMessage,
                onCompose = onCompose,
                onSearch = { navController.navigate(SearchDestination) { launchSingleTop = true } },
                onTab = onTab,
            )
        }
        composable<SearchDestination> {
            SearchRoute(onBack = { navController.popBackStack() }, onOpenMessage = onOpenMessage)
        }
        // iOS opens Réglages from the Boîtes page: the app's Réglages graph, pushed over it.
        composable<MailboxesDestination> {
            MailboxesRoute(onDone = { navController.popBackStack() }, onSettings = onSettings)
        }
    }
}

@Module
@InstallIn(SingletonComponent::class)
object MailListModule {
    @Provides
    fun mailClock(): MailClock = MailClock { ZonedDateTime.now() }

    @Provides
    fun recentSearches(@ApplicationContext context: Context): RecentSearches = PrefsRecentSearches(context)
}
