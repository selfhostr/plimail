package io.selfhostr.plimail.feature.agenda

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import java.time.ZonedDateTime

@Module
@InstallIn(SingletonComponent::class)
object AgendaModule {
    @Provides
    fun clock(): AgendaClock = AgendaClock { ZonedDateTime.now() }
}
