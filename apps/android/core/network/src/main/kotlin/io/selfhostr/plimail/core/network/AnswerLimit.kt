package io.selfhostr.plimail.core.network

import okhttp3.Interceptor
import okhttp3.Response
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.Buffer
import okio.ForwardingSource
import okio.buffer
import java.io.IOException

/** An answer larger than what may be read in memory without the user asking for it. */
class AnswerTooLargeException : IOException("Answer too large")

/**
 * Refuses the answers of more than [maxBytes]. A JSON answer is read whole in memory, several times its size: a mail with
 * 30 MB of images would end the process, and again at each pass, when nobody even opened it.
 */
class AnswerLimitInterceptor(private val maxBytes: Long) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val response = chain.proceed(chain.request())
        val body = response.body ?: return response
        val length = body.contentLength()
        if (length > maxBytes) {
            response.close()
            throw AnswerTooLargeException()
        }
        val counted = object : ForwardingSource(body.source()) {
            private var read = 0L

            override fun read(sink: Buffer, byteCount: Long): Long {
                val n = super.read(sink, byteCount)
                if (n > 0) read += n
                if (read > maxBytes) throw AnswerTooLargeException()
                return n
            }
        }
        return response.newBuilder().body(counted.buffer().asResponseBody(body.contentType(), length)).build()
    }
}
