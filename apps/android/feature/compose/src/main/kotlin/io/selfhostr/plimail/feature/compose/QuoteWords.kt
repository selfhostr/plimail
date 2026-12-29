package io.selfhostr.plimail.feature.compose

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.components.ViewModelComponent
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.core.ui.datePattern

/**
 * The words of the head of a quoted message, which goes into the mail that is sent. The app reads them from its
 * resources ([QuoteModule]); the defaults are the French ones of `values-fr`, for code that has no context.
 */
data class QuoteWords(
    val replyHead: String = "Le %1\$s, %2\$s a écrit :",
    val forwardTitle: String = "---------- Message transféré ----------",
    val from: String = "De : %1\$s",
    val date: String = "Date : %1\$s",
    val subject: String = "Objet : %1\$s",
    val to: String = "À : %1\$s",
    val datePattern: String = "d MMMM yyyy 'à' HH:mm",
)

@Module
@InstallIn(ViewModelComponent::class)
internal object QuoteModule {
    @Provides
    fun quoteWords(@ApplicationContext context: Context): QuoteWords = quoteWordsOf(context)
}

internal fun quoteWordsOf(context: Context) = QuoteWords(
    replyHead = context.getString(R.string.quote_reply_head),
    forwardTitle = context.getString(R.string.quote_forward_title),
    from = context.getString(R.string.quote_from),
    date = context.getString(R.string.quote_date),
    subject = context.getString(R.string.quote_subject),
    to = context.getString(R.string.quote_to),
    datePattern = datePattern(context.getString(R.string.quote_date_pattern)),
)
