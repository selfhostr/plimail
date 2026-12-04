package io.selfhostr.plimail.feature.login

import com.google.zxing.BarcodeFormat
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

/** The decoder reads a QR code from a luminance plane laid out as a camera frame (row stride wider than the image). */
class QrDecoderTest {
    private val payload = "https://mail.example.org/qr#pair=" + "a".repeat(43)

    private fun frame(text: String?, width: Int = 480, height: Int = 360, stride: Int = 512): ByteArray {
        val data = ByteArray(stride * height) { 0xC8.toByte() }
        if (text != null) {
            val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 300, 300)
            val left = (width - matrix.width) / 2
            val top = (height - matrix.height) / 2
            for (y in 0 until matrix.height) for (x in 0 until matrix.width) {
                if (matrix[x, y]) data[(top + y) * stride + left + x] = 0x10
            }
        }
        return data
    }

    @Test
    fun `reads the payload of a frame`() {
        val source = PlanarYUVLuminanceSource(frame(payload), 512, 360, 0, 0, 480, 360, false)
        assertEquals(payload, QrDecoder().decode(source))
    }

    @Test
    fun `an empty frame reads nothing, and the decoder can read again after`() {
        val decoder = QrDecoder()
        assertNull(decoder.decode(PlanarYUVLuminanceSource(frame(null), 512, 360, 0, 0, 480, 360, false)))
        assertEquals(payload, decoder.decode(PlanarYUVLuminanceSource(frame(payload), 512, 360, 0, 0, 480, 360, false)))
    }
}
