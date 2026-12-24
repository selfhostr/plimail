package io.selfhostr.plimail.feature.mailread

import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import kotlinx.coroutines.Dispatchers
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
        private const val MAX_WIDTH_PX = 1600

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

/**
 * The PDF shown in Plimail when no app of the phone reads it: full screen, the pages one under the other,
 * « Enregistrer » to keep the file in the user's files.
 */
@Composable
internal fun PdfPreviewDialog(file: File, onSave: () -> Unit, onDismiss: () -> Unit) {
    val pages by produceState<PdfState>(PdfState.Loading, file) {
        val opened = withContext(Dispatchers.IO) { RendererPdfPages.open(file) }
        value = opened?.let { PdfState.Ready(it) } ?: PdfState.Failed
    }
    DisposableEffect(pages) {
        onDispose { (pages as? PdfState.Ready)?.pages?.let { (it as? AutoCloseable)?.close() } }
    }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        PdfPreviewScreen(file.name, pages, onSave, onDismiss)
    }
}

internal sealed interface PdfState {
    data object Loading : PdfState
    data object Failed : PdfState
    data class Ready(val pages: PdfPages) : PdfState
}

/** The preview's page: a top line (close, the file name, « Enregistrer »), then the pages or why there are none. */
@Composable
internal fun PdfPreviewScreen(name: String, state: PdfState, onSave: () -> Unit, onClose: () -> Unit) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val close = stringResource(R.string.read_pdf_close)
                IconButton(onClick = onClose, modifier = Modifier.semantics { contentDescription = close }) {
                    Icon(Symbols.Close, contentDescription = null, tint = colors.ink)
                }
                Text(
                    name,
                    modifier = Modifier.weight(1f).semantics { heading() },
                    style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                TextButton(onClick = onSave) { Text(stringResource(R.string.read_attachment_save), color = colors.info) }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (state) {
                    PdfState.Loading -> CircularProgressIndicator(Modifier.align(Alignment.Center).size(28.dp), color = colors.ink2, strokeWidth = 2.dp)
                    PdfState.Failed -> Text(
                        stringResource(R.string.read_pdf_failed),
                        modifier = Modifier.align(Alignment.Center).padding(24.dp),
                        style = TextStyle(fontSize = 15.sp, lineHeight = 21.sp),
                        color = colors.ink2,
                        textAlign = TextAlign.Center,
                    )
                    is PdfState.Ready -> PdfPageList(state.pages)
                }
            }
        }
    }
}

@Composable
private fun PdfPageList(pages: PdfPages) {
    val colors = PlimailTheme.colors
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val widthPx = with(LocalDensity.current) { (maxWidth - 32.dp).roundToPx() }
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(pages.count) { index ->
                val label = stringResource(R.string.read_pdf_page, index + 1, pages.count)
                var bitmap by remember(pages, index) { mutableStateOf<ImageBitmap?>(null) }
                LaunchedEffect(pages, index, widthPx) { bitmap = pages.render(index, widthPx) }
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

/** No app of the phone opens the attachment (and it is no PDF Plimail can show): say so and offer to save it. */
@Composable
internal fun NoAppDialog(name: String, onSave: () -> Unit, onDismiss: () -> Unit) {
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.read_no_app_title)) },
        text = { Text(stringResource(R.string.read_no_app_text, name)) },
        confirmButton = { TextButton(onClick = onSave) { Text(stringResource(R.string.read_attachment_save)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.read_cancel)) } },
    )
}
