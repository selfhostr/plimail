package io.selfhostr.plimail.feature.settings

import android.annotation.SuppressLint
import android.graphics.Color as AndroidColor
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius

/**
 * A signature as it will look: its sanitized HTML (the server keeps only a safe set of tags) in a WebView with
 * JavaScript off, no way out through a link, and the images already inlined by the view model.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun SignaturePreview(html: String, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    val ink = colors.ink
    val page = colors.surface2
    Surface(
        shape = RoundedCornerShape(Radius.field),
        color = page,
        border = BorderStroke(1.dp, colors.lineStrong),
        modifier = modifier.fillMaxWidth().height(180.dp),
    ) {
        AndroidView(
            factory = { context ->
                WebView(context).apply {
                    settings.javaScriptEnabled = false
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    setBackgroundColor(AndroidColor.TRANSPARENT)
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                    }
                }
            },
            update = { view ->
                val doc = pageOf(html, ink)
                if (view.tag != doc) {
                    view.tag = doc
                    view.loadDataWithBaseURL(null, doc, "text/html", "utf-8", null)
                }
            },
            onRelease = { it.destroy() },
        )
    }
}

private fun pageOf(html: String, ink: Color): String {
    val hex = "#%06x".format(ink.toArgb() and 0xFFFFFF)
    return "<!doctype html><html><head><meta charset=\"utf-8\">" +
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
        "<style>body{margin:12px;font:15px sans-serif;color:$hex;word-wrap:break-word}img{max-width:100%;height:auto}a{color:inherit}</style>" +
        "</head><body>$html</body></html>"
}
