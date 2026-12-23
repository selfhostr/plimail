package io.selfhostr.plimail.feature.rooms

import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import kotlinx.serialization.json.JsonObject
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.Path
import javax.inject.Singleton

/** The routes of specs/api/chat-rooms.md the phone uses (the LiveKit webhook is the server's). */
internal interface RoomsApi {
    @GET("api/chat/rooms")
    suspend fun rooms(): Response<RoomsResponse>

    @POST("api/chat/rooms")
    suspend fun create(@Body body: CreateRoomBody): Response<RoomResponse>

    /** [body] is built as JSON so that `limit: null` (no limit) can be sent. */
    @PATCH("api/chat/rooms/{id}")
    suspend fun update(@Path("id") id: String, @Body body: JsonObject): Response<RoomResponse>

    /** v2.6: take the room off the caller's own list, or put it back. */
    @PATCH("api/chat/rooms/{id}/settings")
    suspend fun setSettings(@Path("id") id: String, @Body body: JsonObject): Response<JsonObject>

    /** The preferences, whole: `chatOrder.rooms` is read from it. */
    @GET("api/auth/preferences")
    suspend fun preferences(): Response<JsonObject>

    @DELETE("api/chat/rooms/{id}")
    suspend fun delete(@Path("id") id: String): Response<OkResponse>

    @POST("api/chat/rooms/{id}/join")
    suspend fun join(@Path("id") id: String): Response<ChatRoomJoin>

    @POST("api/chat/rooms/{id}/participants/{identity}/mute")
    suspend fun mute(@Path("id") id: String, @Path("identity") identity: String): Response<OkResponse>

    @DELETE("api/chat/rooms/{id}/participants/{identity}")
    suspend fun remove(@Path("id") id: String, @Path("identity") identity: String): Response<OkResponse>

    /** chat.roomPresence: 404 when not in that room with this session, or on an older server. */
    @POST("api/chat/rooms/{id}/presence")
    suspend fun presence(@Path("id") id: String, @Body body: PresenceBody): Response<OkResponse>

    @GET("api/chat/members")
    suspend fun members(): Response<MembersResponse>
}

@Module
@InstallIn(SingletonComponent::class)
internal object RoomsModule {
    @Provides
    @Singleton
    fun roomsApi(retrofit: Retrofit): RoomsApi = retrofit.create(RoomsApi::class.java)
}
