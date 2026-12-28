package io.selfhostr.plimail.feature.mailread

import android.annotation.SuppressLint
import android.graphics.Color
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.layout
import androidx.compose.ui.viewinterop.AndroidView
import io.selfhostr.plimail.core.designsystem.DarkColors
import io.selfhostr.plimail.core.designsystem.LightColors
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Radius
import java.io.ByteArrayInputStream

private fun androidx.compose.ui.graphics.Color.css() = String.format("#%06X", toArgb() and 0xFFFFFF)

private val darkPalette = BodyPalette(DarkColors.inkBody.css(), DarkColors.info.css(), DarkColors.lineStrong.css(), DarkColors.canvas.css())
private val lightPalette = BodyPalette(LightColors.inkBody.css(), LightColors.info.css(), LightColors.lineStrong.css(), "#FFFFFF")

/** Compose lays nothing out from 2^24 px on, and throws: the message says how tall it is, and the reader adds to it. */
internal const val MAX_BODY_PX = 8_000_000

/** Cut at [MAX_BODY_PX], thousands of screens down. */
internal fun Modifier.boundedHeight(): Modifier = clipToBounds().layout { measurable, constraints ->
    val body = measurable.measure(constraints)
    layout(body.width, body.height.coerceAtMost(MAX_BODY_PX)) { body.place(0, 0) }
}

/**
 * A message body in a WebView that can do nothing but show it: no file or content access, no network of its own
 * (every load goes through [BodyResources]: only this message's image proxy), and a link is never followed: it goes
 * to [onLink], which asks before opening the browser. JavaScript is on only for an HTML email recoloured for the dark
 * theme ([BodyDarkening]), and then only the app's script runs: the page's Content-Security-Policy refuses its own.
 */
// The app's darkening script is the only one that runs: see [BodyDocument.csp].
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun MessageBodyView(messageId: String, body: ReaderBody, resources: BodyResources, onLink: (String) -> Unit, modifier: Modifier = Modifier) {
    val dark = PlimailTheme.colors == DarkColors
    val document = remember(body, dark) { BodyDocument.build(body, dark, darkPalette, lightPalette) }
    val recolor = BodyDarkening.applies(body, dark)
    val link by rememberUpdatedState(onLink)
    // A light-only text email in the dark theme sits in a white card; an HTML one is recoloured instead.
    val card = if (dark && body.lightOnly && !recolor) Modifier.clip(RoundedCornerShape(Radius.card)).background(androidx.compose.ui.graphics.Color.White) else Modifier
    AndroidView(
        modifier = modifier.fillMaxWidth().then(card).boundedHeight(),
        factory = { context ->
            WebView(context).apply {
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
                harden(settings)
                setBackgroundColor(Color.TRANSPARENT)
                isVerticalScrollBarEnabled = false
                isHorizontalScrollBarEnabled = false
                webViewClient = ReaderClient(messageId, resources) { url -> link(url) }
                // A pinch belongs to the body, not to the scrolling reader around it.
                setOnTouchListener { v, event ->
                    if (event.pointerCount > 1) v.parent?.requestDisallowInterceptTouchEvent(true)
                    false
                }
            }
        },
        update = { view ->
            if (view.tag != document) {
                view.tag = document
                val script = if (recolor) BodyDarkening.script(darkPalette) else null
                view.settings.javaScriptEnabled = script != null
                (view.webViewClient as? ReaderClient)?.darkening = script
                view.loadDataWithBaseURL(BodyDocument.baseUrl, document, "text/html", "utf-8", null)
            }
        },
        onRelease = { it.destroy() },
    )
}

@SuppressLint("SetJavaScriptEnabled")
private fun harden(settings: WebSettings) {
    settings.javaScriptEnabled = false
    settings.javaScriptCanOpenWindowsAutomatically = false
    settings.setSupportMultipleWindows(false)
    settings.allowFileAccess = false
    settings.allowContentAccess = false
    @Suppress("DEPRECATION")
    settings.allowFileAccessFromFileURLs = false
    @Suppress("DEPRECATION")
    settings.allowUniversalAccessFromFileURLs = false
    settings.domStorageEnabled = false
    settings.setGeolocationEnabled(false)
    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    settings.cacheMode = WebSettings.LOAD_NO_CACHE
    settings.mediaPlaybackRequiresUserGesture = true
    // Fitted to the width, then pinch to zoom (retour 91), without the old +/- buttons.
    settings.useWideViewPort = true
    settings.loadWithOverviewMode = true
    settings.setSupportZoom(true)
    settings.builtInZoomControls = true
    settings.displayZoomControls = false
    settings.safeBrowsingEnabled = true
}

private class ReaderClient(
    private val messageId: String,
    private val resources: BodyResources,
    private val onLink: (String) -> Unit,
) : WebViewClient() {
    /** The script that darkens the page once it is laid out ([BodyDarkening]), null when it is not recoloured. */
    var darkening: String? = null

    override fun onPageFinished(view: WebView, url: String?) {
        val script = darkening ?: return
        // The script shows the page when it is done, even after a failure; the page is shown again regardless.
        view.evaluateJavascript(script) { view.evaluateJavascript(BodyDarkening.REVEAL, null) }
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        // Only a link the user touched; a redirect (meta refresh) is dropped.
        if (request.isForMainFrame && request.hasGesture()) {
            val url = request.url.toString()
            view.post { onLink(url) }
        }
        return true
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        // The document itself is the data given to loadDataWithBaseURL; any other main-frame load is
        // refused in shouldOverrideUrlLoading.
        if (request.isForMainFrame) return null
        val image = resources.fetch(messageId, request.url.toString()) ?: return blocked()
        return WebResourceResponse(image.mimeType, null, 200, "OK", mapOf("Cache-Control" to "no-store"), image.stream)
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean = true

    private fun blocked() = WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
}
