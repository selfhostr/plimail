package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class EnumValueConverterTest {
    @Test
    fun `a generated enum goes on the wire as its value, not its constant name`() = runTest {
        MockServer().use { mock ->
            mock.enqueueJson(415, """{"error":"Not thumbnailable"}""")
            mock.api<MailApi>().mailGetAttachmentThumbnail("m", "2", MailApi.PropertySizeMailGetAttachmentThumbnail._128)
            assertEquals("/api/mail/messages/m/attachments/2/thumbnail?size=128", mock.server.takeRequest().path)
        }
    }
}
