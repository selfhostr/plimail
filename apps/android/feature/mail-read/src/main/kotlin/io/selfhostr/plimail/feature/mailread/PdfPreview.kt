package io.selfhostr.plimail.feature.mailread

import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/** The pages of a PDF, drawn one at a time at a given width (in pixels). */
internal interface PdfPages {
    val count: Int

    /** Width over height of page [index]. */
    fun ratio(index: Int): Float

    suspend fun render(index: Int, widthPx: Int): ImageBitmap?
}

private const val A4_RATIO = 210f / 297f

/** Width over height; a page with no width or no height is shown as an A4, and an extreme one no longer than the layout can hold. */
internal fun pageRatio(width: Int, height: Int): Float =
    if (width <= 0 || height <= 0) A4_RATIO else (width.toFloat() / height).coerceIn(1f / 50, 50f)

/**
 * [PdfPages] of a file through the platform's `PdfRenderer`: one page open at a time (the renderer allows no
 * more), on the IO threads, on a white sheet (a PDF page has no background of its own).
 */
internal class RendererPdfPages private constructor(private val fd: ParcelFileDescriptor, private val renderer: PdfRenderer) : PdfPages, AutoCloseable {
    private val lock = Mutex()
    private val ratios = FloatArray(renderer.pageCount) { i ->
        renderer.openPage(i).use { p -> pageRatio(p.width, p.height) }
    }

    override val count: Int get() = ratios.size

    override fun ratio(index: Int): Float = ratios[index]

    override suspend fun render(index: Int, widthPx: Int): ImageBitmap? = withContext(Dispatchers.IO) {
        lock.withLock {
            runCatching {
                renderer.openPage(index).use { page ->
                    val width = widthPx.coerceIn(1, MAX_WIDTH_PX)
                    val height = (width / ratios[index]).toInt().coerceAtLeast(1)
                    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                    bitmap.eraseColor(AndroidColor.WHITE)
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    bitmap.asImageBitmap()
                }
            }.getOrNull()
        }
    }

    override fun close() {
        runCatching { renderer.close() }
        runCatching { fd.close() }
    }

    companion object {
        private const val MAX_WIDTH_PX = 2400

        /** Null when the file is not a PDF the platform can read (damaged, or protected by a password). */
        fun open(file: File): RendererPdfPages? {
            val fd = runCatching { ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY) }.getOrNull() ?: return null
            return try {
                RendererPdfPages(fd, PdfRenderer(fd))
            } catch (_: Exception) {
                runCatching { fd.close() }
                null
            }
        }
    }
}

/** The pages of [file], closed when the preview leaves. */
@Composable
internal fun rememberPdf(file: File): PdfState {
    val pages by produceState<PdfState>(PdfState.Loading, file) {
        val opened = withContext(Dispatchers.IO) { RendererPdfPages.open(file) }
        value = opened?.let { PdfState.Ready(it) } ?: PdfState.Failed
    }
    DisposableEffect(pages) {
        onDispose { (pages as? PdfState.Ready)?.pages?.let { (it as? AutoCloseable)?.close() } }
    }
    return pages
}

internal sealed interface PdfState {
    data object Loading : PdfState
    data object Failed : PdfState
    data class Ready(val pages: PdfPages) : PdfState
}

/** The pages one under the other, or why there are none. */
@Composable
internal fun PdfPreview(state: PdfState) {
    when (state) {
        PdfState.Loading -> PreviewLoading()
        PdfState.Failed -> PreviewFailed(stringResource(R.string.read_pdf_failed))
        is PdfState.Ready -> PdfPageList(state.pages)
    }
}

/** Two fingers make the pages larger, up to [PREVIEW_ZOOM]; one finger then goes sideways too. */
@Composable
private fun PdfPageList(pages: PdfPages) {
    val colors = PlimailTheme.colors
    var zoom by remember(pages) { mutableFloatStateOf(1f) }
    val pinch = rememberTransformableState { change, _, _ -> zoom = (zoom * change).coerceIn(1f, PREVIEW_ZOOM) }
    BoxWithConstraints(Modifier.fillMaxSize().transformable(pinch, canPan = { false })) {
        val width = maxWidth * zoom
        val widthPx = with(LocalDensity.current) { (width - 32.dp).roundToPx() }
        Box(Modifier.fillMaxSize().horizontalScroll(rememberScrollState())) {
            LazyColumn(
                Modifier.width(width).fillMaxHeight(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(pages.count) { index ->
                    val label = stringResource(R.string.read_pdf_page, index + 1, pages.count)
                    var bitmap by remember(pages, index) { mutableStateOf<ImageBitmap?>(null) }
                    LaunchedEffect(pages, index, widthPx) {
                        // While the fingers move, the page drawn before is only made larger.
                        if (bitmap != null) delay(200)
                        bitmap = pages.render(index, widthPx) ?: bitmap
                    }
                    Box(
                        Modifier.fillMaxWidth().aspectRatio(pages.ratio(index)).background(Color.White).border(1.dp, colors.line)
                            .semantics { contentDescription = label },
                    ) {
                        bitmap?.let { Image(it, contentDescription = null, modifier = Modifier.fillMaxSize()) }
                    }
                }
            }
        }
    }
}
