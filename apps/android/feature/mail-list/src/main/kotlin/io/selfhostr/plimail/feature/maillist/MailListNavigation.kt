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

@Serializable
data object NewslettersDestination

/**
 * The mail list graph. The screens it does not own yet (the reader, compose, the other tabs) are
 * the app's callbacks.
 */
fun NavGraphBuilder.mailListGraph(
    navController: NavController,
    onOpenMessage: (OpenMessage) -> Unit,
    onCompose: () -> Unit,
    onScheduled: () -> Unit,
    onTab: (MainTab) -> Unit,
    /** Writes the mail that asks a sender to stop, from the address that receives its newsletter. */
    onPrepareMail: (mailto: String, accountId: String, recipients: List<String>) -> Unit = { _, _, _ -> },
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
        composable<MailboxesDestination> {
            MailboxesRoute(
                onDone = { navController.popBackStack() },
                onScheduled = onScheduled,
                onNewsletters = { navController.navigate(NewslettersDestination) { launchSingleTop = true } },
            )
        }
        composable<NewslettersDestination> {
            NewslettersRoute(onBack = { navController.popBackStack() }, onPrepareMail = onPrepareMail)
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
