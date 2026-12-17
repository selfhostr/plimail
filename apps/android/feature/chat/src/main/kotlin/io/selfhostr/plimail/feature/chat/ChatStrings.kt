package io.selfhostr.plimail.feature.chat

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent

/** The few words a view model writes into data (the « Vous » of a preview), read from the resources. */
internal class ChatStrings(val you: String)

@Module
@InstallIn(SingletonComponent::class)
internal object ChatStringsModule {
    @Provides
    fun chatStrings(@ApplicationContext context: Context): ChatStrings = ChatStrings(you = context.getString(R.string.chat_you))
}
