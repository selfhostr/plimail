package io.selfhostr.plimail.core.network

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class RequestedWithTest {
    private fun sent(request: Request): Request {
        var seen: Request? = null
        val last = Interceptor { chain ->
            seen = chain.request()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("ok")
                .body("{}".toResponseBody()).build()
        }
        val current = CurrentServer().apply { set(ServerUrl.parse("https://mail.example.org")!!, null) }
        PlimailHttp.client(current).newBuilder().addInterceptor(last).build().newCall(request).execute().close()
        return seen!!
    }

    @Test
    fun `a pairing call made before any sign-in carries X-Requested-With`() {
        val request = Request.Builder().url("http://plimail.invalid/api/auth/qr/pairings/claim")
            .post("{}".toRequestBody("application/json".toMediaType())).build()
        assertEquals("Plimail", sent(request).header("X-Requested-With"))
    }
}
