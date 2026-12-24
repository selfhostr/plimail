package io.selfhostr.plimail.core.database

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object DatabaseModule {
    /** One storage for the lists and opened messages ([MailCache]) and for the mail kept by itself ([KeptMail]). */
    @Provides
    @Singleton
    fun storage(@ApplicationContext context: Context): RoomMailCache = RoomMailCache.open(context)

    @Provides
    fun mailCache(storage: RoomMailCache): MailCache = storage

    @Provides
    fun keptMail(storage: RoomMailCache): KeptMail = storage
}
