package io.selfhostr.plimail.feature.contacts

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import io.selfhostr.plimail.core.auth.KeptMove
import io.selfhostr.plimail.core.auth.MoveEnd
import io.selfhostr.plimail.core.auth.MoveHandler
import io.selfhostr.plimail.core.auth.MoveKind
import io.selfhostr.plimail.core.auth.MoveOriginal
import io.selfhostr.plimail.core.network.PlimailHttp
import kotlinx.serialization.json.JsonElement
import javax.inject.Inject

/** The contacts deleted from one address book to be made in another, whose form is gone ([ContactCreation]). */
class ContactMoves @Inject constructor(private val repository: ContactsRepository, private val notices: ContactNotices) : MoveHandler {
    override val kind = MoveKind.Contact

    override suspend fun read(original: MoveOriginal) {
        repository.get(ContactSource.of(original.place ?: ContactSource.LOCAL_KEY), original.id)
    }

    override suspend fun create(content: JsonElement, key: String, again: Boolean): String {
        val wanted = PlimailHttp.json.decodeFromJsonElement(WantedContact.serializer(), content)
        return repository.create(wanted.target, wanted.draft, key).id
    }

    override fun tell(move: KeptMove) {
        val kind = when (move.end) {
            MoveEnd.Untouched -> ContactNotice.Kind.Untouched
            MoveEnd.Removed -> ContactNotice.Kind.Removed
            MoveEnd.Unsure -> ContactNotice.Kind.RemovedUnsure
            null -> ContactNotice.Kind.UnderWay
        }
        notices.say(ContactNotice(kind, move.title, move.id))
    }

    override fun over(move: String, made: Boolean) {
        notices.over(move)
        if (made) repository.changed()
    }
}

@Module
@InstallIn(SingletonComponent::class)
interface ContactMovesModule {
    @Binds
    @IntoSet
    fun contactMoves(moves: ContactMoves): MoveHandler
}
