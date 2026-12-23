package io.selfhostr.plimail.feature.settings

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.core.network.NotificationPlaces
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import retrofit2.Retrofit
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.PATCH
import retrofit2.http.Path
import javax.inject.Singleton

/**
 * The chat routes of Notifications, as plain JSON: whether the person is in an organisation, their conversations with
 * what applies to each, and one conversation's choice (specs/api/chat.md, Mute and hide).
 */
interface ChatPlacesApi {
    @GET("api/chat/me")
    suspend fun me(): JsonObject

    @GET("api/chat/conversations")
    suspend fun conversations(): JsonObject

    @PATCH("api/chat/conversations/{id}/settings")
    suspend fun setSettings(@Path("id") id: String, @Body body: JsonObject): JsonObject
}

@Module
@InstallIn(SingletonComponent::class)
object ChatPlacesModule {
    @Provides
    @Singleton
    fun chatPlacesApi(retrofit: Retrofit): ChatPlacesApi = retrofit.create(ChatPlacesApi::class.java)
}

/** A conversation of the Notifications table. [hasChoice]: the server says `notifications` at all (a newer one). */
data class PlacesConversation(val id: String, val name: String, val isTeam: Boolean, val choice: String, val hidden: Boolean, val hasChoice: Boolean)

internal fun parseConversations(root: JsonObject): List<PlacesConversation> =
    (root["conversations"] as? JsonArray).orEmpty().mapNotNull { e ->
        val o = e as? JsonObject ?: return@mapNotNull null
        val id = o.text("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val known = NotificationPlaces.known(o.text("notifications"))
        PlacesConversation(
            id = id,
            name = o.text("name").orEmpty(),
            isTeam = o.text("kind") == "team",
            choice = known ?: NotificationPlaces.ALL,
            hidden = (o["hidden"] as? JsonPrimitive)?.content == "true",
            hasChoice = known != null,
        )
    }

private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/** The person is in an organisation: `chat.me` says `org`. A server without chat, or any failure, is not. */
internal fun inOrganisation(me: JsonObject): Boolean = me["org"].let { it != null && it !is kotlinx.serialization.json.JsonNull }

/** `chatNotifications` of the preferences when it is there, else null (an older server, or never chosen). */
internal fun usualOf(preferences: JsonObject): String? = NotificationPlaces.known((preferences["chatNotifications"] as? JsonPrimitive)?.takeIf { it.isString }?.content)

/**
 * The conversations to list under the default: those whose choice differs from it (hidden ones left out, as on the web)
 * and those just changed here, which stay in sight whatever they became.
 */
internal fun exceptions(all: List<PlacesConversation>, usual: String, touched: Set<String>): List<PlacesConversation> =
    all.filter { !it.hidden && (it.choice != usual || it.id in touched) }

/** What the Messagerie part shows: nothing outside an organisation, the default only where the server has it. */
data class ChatPlacesView(val show: Boolean, val showDefault: Boolean, val lines: List<PlacesConversation>, val all: Int, val moreButton: Boolean)

internal fun chatPlacesView(state: ChatDefaultUiState, accountsKnowPlaces: Boolean): ChatPlacesView {
    val list = state.conversations.filter { !it.hidden }
    val showDefault = state.hasKey || accountsKnowPlaces
    val show = state.member && (showDefault || list.any { it.hasChoice })
    val usual = state.choice ?: NotificationPlaces.ALL
    val differing = exceptions(state.conversations, usual, state.touched)
    val lines = if (state.showAll) list else differing
    return ChatPlacesView(show, showDefault && state.choice != null, lines, list.size, state.showAll || list.size > differing.size)
}
