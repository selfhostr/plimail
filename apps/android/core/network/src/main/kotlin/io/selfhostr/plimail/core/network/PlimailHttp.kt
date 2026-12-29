package io.selfhostr.plimail.core.network

import kotlinx.serialization.json.Json
import kotlinx.serialization.serializer
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.contextual
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.RequestBody
import okhttp3.ResponseBody
import retrofit2.Converter
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.converter.scalars.ScalarsConverterFactory
import java.lang.reflect.Type
import java.util.concurrent.TimeUnit

/** The HTTP stack of the generated client: OkHttp, the current server, the bearer token, kotlinx.serialization. */
object PlimailHttp {
    /**
     * For what the server answers. Lenient on input: the contract objects are not strict (extra fields are fine)
     * and a missing nullable key reads as null (`explicitNulls = false`).
     */
    val json: Json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        coerceInputValues = true
        isLenient = false
        serializersModule = SerializersModule { contextual(java.math.BigDecimal::class, BigDecimalSerializer) }
    }

    /**
     * For request bodies. With [json]'s `explicitNulls = false` a required nullable property set to null
     * (`auth.updateProfile` `displayName`, `auth.updateRecoveryEmail` `email`, the `rule` of a recurrence PUT)
     * would be left out, and the server refuses a body without it. Here it is sent as `null`. Optional
     * properties are unchanged: their default (`null`, or [Patch.Absent]) is still left out, `encodeDefaults`
     * being off.
     */
    val requestJson: Json = Json(json) { explicitNulls = true }

    fun client(
        current: CurrentServer,
        builder: OkHttpClient.Builder = OkHttpClient.Builder(),
        now: () -> Long = System::currentTimeMillis,
    ): OkHttpClient {
        val connections = ConnectionPool()
        return builder
            .connectionPool(connections)
            .addInterceptor(ServerUrlInterceptor(current))
            .addInterceptor(RequestedWithInterceptor())
            .addInterceptor(AcceptLanguageInterceptor())
            .addInterceptor(BearerInterceptor(current))
            .addInterceptor(InvalidTokenInterceptor(current))
            .addInterceptor(SentOnceInterceptor(connections, now))
            .addNetworkInterceptor(SentOnceInterceptor.Redirected)
            .addNetworkInterceptor(PublicNoRedirectInterceptor())
            .addNetworkInterceptor(SameHostRedirectInterceptor())
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
    }

    /**
     * [client] for a WebSocket, never redirected: OkHttp does not run the network interceptors on it, so
     * [SameHostRedirectInterceptor] would not see where it goes.
     */
    fun socketClient(client: OkHttpClient): OkHttpClient.Builder =
        client.newBuilder().followRedirects(false).followSslRedirects(false)

    fun retrofit(client: Call.Factory): Retrofit =
        Retrofit.Builder()
            .baseUrl(ServerUrlInterceptor.PLACEHOLDER_BASE)
            .callFactory(BusyCallFactory(client))
            .addConverterFactory(EnumValueConverterFactory)
            .addConverterFactory(ScalarsConverterFactory.create())
            .addConverterFactory(JsonConverterFactory)
            .build()
}

/** Request bodies with [PlimailHttp.requestJson], answers with [PlimailHttp.json]. */
internal object JsonConverterFactory : Converter.Factory() {
    private val mediaType = "application/json".toMediaType()
    private val requests = PlimailHttp.requestJson.asConverterFactory(mediaType)
    private val responses = PlimailHttp.json.asConverterFactory(mediaType)

    /** Not the stock reader: an enumeration value of a later server must not lose the whole answer ([decodeLenient]). */
    private fun lenient(type: Type): Converter<ResponseBody, Any?>? {
        val serializer = runCatching { PlimailHttp.json.serializersModule.serializer(type) }.getOrNull() ?: return null
        return Converter { body -> body.use { PlimailHttp.json.decodeLenient(serializer, it.string()) } }
    }

    override fun requestBodyConverter(
        type: Type,
        parameterAnnotations: Array<out Annotation>,
        methodAnnotations: Array<out Annotation>,
        retrofit: Retrofit,
    ): Converter<*, RequestBody>? = requests.requestBodyConverter(type, parameterAnnotations, methodAnnotations, retrofit)

    override fun responseBodyConverter(
        type: Type,
        annotations: Array<out Annotation>,
        retrofit: Retrofit,
    ): Converter<ResponseBody, *>? = lenient(type) ?: responses.responseBodyConverter(type, annotations, retrofit)
}
