package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.models.AttachmentInfo
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.math.BigDecimal

class BigDecimalSerializerTest {
    @Test
    fun `a JSON number typed BigDecimal decodes and encodes back as a number`() {
        val json = """{"part":"2","filename":"plan.pdf","type":"application/pdf","size":188416,"encoding":"base64"}"""
        val info = PlimailHttp.json.decodeFromString(AttachmentInfo.serializer(), json)
        assertEquals(BigDecimal(188416), info.propertySize)
        val out = PlimailHttp.json.encodeToString(AttachmentInfo.serializer(), info)
        assertEquals(true, "\"size\":188416" in out, out)
    }
}
