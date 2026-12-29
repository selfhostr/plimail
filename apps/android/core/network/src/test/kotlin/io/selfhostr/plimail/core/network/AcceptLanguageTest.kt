package io.selfhostr.plimail.core.network

import java.util.Locale
import okhttp3.Interceptor
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class AcceptLanguageTest {
    private val phone = Locale.getDefault()

    @AfterEach
    fun back() = Locale.setDefault(phone)

    private fun asked(tag: String): String? {
        Locale.setDefault(Locale.forLanguageTag(tag))
        var seen: Request? = null
        val last = Interceptor { chain ->
            seen = chain.request()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("ok")
                .body("{}".toResponseBody()).build()
        }
        val current = CurrentServer().apply { set(ServerUrl.parse("https://mail.example.org")!!, null) }
        PlimailHttp.client(current).newBuilder().addInterceptor(last).build()
            .newCall(Request.Builder().url("https://mail.example.org/api/x").build()).execute().close()
        return seen!!.header("Accept-Language")
    }

    @Test
    fun `a phone in another language asks the server for English`() = assertEquals("en", asked("es-ES"))

    @Test
    fun `the four languages ask for nothing, as before`() {
        for (tag in listOf("fr-CH", "en-GB", "de-DE", "it-IT")) assertEquals(null, asked(tag))
    }
}
