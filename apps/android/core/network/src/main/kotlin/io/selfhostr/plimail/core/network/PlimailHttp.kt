package io.selfhostr.plimail.core.network

import kotlinx.serialization.json.Json
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.contextual
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.converter.scalars.ScalarsConverterFactory
import java.util.concurrent.TimeUnit

/** The HTTP stack of the generated client: OkHttp, the current server, the bearer token, kotlinx.serialization. */
object PlimailHttp {
    /** Lenient on input (the contract objects are not strict: extra fields are fine), no nulls invented on output. */
    val json: Json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        coerceInputValues = true
        isLenient = false
        serializersModule = SerializersModule { contextual(java.math.BigDecimal::class, BigDecimalSerializer) }
    }

    fun client(current: CurrentServer, builder: OkHttpClient.Builder = OkHttpClient.Builder()): OkHttpClient =
        builder
            .addInterceptor(ServerUrlInterceptor(current))
            .addInterceptor(BearerInterceptor(current))
            .addInterceptor(InvalidTokenInterceptor(current))
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()

    fun retrofit(client: OkHttpClient): Retrofit =
        Retrofit.Builder()
            .baseUrl(ServerUrlInterceptor.PLACEHOLDER_BASE)
            .client(client)
            .addConverterFactory(EnumValueConverterFactory)
            .addConverterFactory(ScalarsConverterFactory.create())
            .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
            .build()
}
