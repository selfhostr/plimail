package io.selfhostr.plimail.feature.mailread

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.designsystem.Symbols
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.max

/** How much larger than the screen two fingers make a page or a picture. */
internal const val PREVIEW_ZOOM = 5f

/** What Plimail shows itself, over the mail; any other file goes to an app of the phone. */
internal enum class PreviewKind { Pdf, Picture }

private val pictureTypes = setOf("image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "image/heic", "image/heif")

internal fun previewKindOf(mime: String): PreviewKind? = when (mime) {
    PDF_MIME -> PreviewKind.Pdf
    in pictureTypes -> PreviewKind.Picture
    else -> null
}

/** An attachment over the whole screen: the cross, its name, the other apps and the share sheet, then the document under them. */
@Composable
internal fun FilePreviewDialog(file: File, kind: PreviewKind, onOpenWith: () -> Unit, onShare: () -> Unit, onDismiss: () -> Unit) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        FilePreviewScreen(file.name, onOpenWith, onShare, onDismiss) {
            when (kind) {
                PreviewKind.Pdf -> PdfPreview(rememberPdf(file))
                PreviewKind.Picture -> PicturePreview(rememberPicture(file))
            }
        }
    }
}

/**
 * The preview's page. The buttons have a line of their own above the document, whatever it is and in whatever state: they
 * are never over it, so the way out always shows.
 */
@Composable
internal fun FilePreviewScreen(name: String, onOpenWith: () -> Unit, onShare: () -> Unit, onClose: () -> Unit, document: @Composable () -> Unit) {
    val colors = PlimailTheme.colors
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                RoundIconButton(Symbols.Close, stringResource(R.string.read_pdf_close), onClose, Modifier.testTag("previewClose"))
                Text(
                    name,
                    modifier = Modifier.weight(1f).semantics { heading() },
                    style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.MiddleEllipsis,
                )
                RoundIconButton(Symbols.OpenInNew, stringResource(R.string.read_preview_open_with), onOpenWith, Modifier.testTag("previewOpenWith"))
                RoundIconButton(ReadIcons.Share, stringResource(R.string.read_attachment_share, name), onShare, Modifier.testTag("previewShare"))
            }
            Box(Modifier.weight(1f).fillMaxWidth().clipToBounds()) { document() }
        }
    }
}

@Composable
internal fun PreviewLoading() {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(Modifier.size(28.dp), color = PlimailTheme.colors.ink2, strokeWidth = 2.dp)
    }
}

@Composable
internal fun PreviewFailed(text: String) {
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(fontSize = 15.sp, lineHeight = 21.sp, textAlign = TextAlign.Center), color = PlimailTheme.colors.ink2)
    }
}

internal sealed interface PictureState {
    data object Loading : PictureState
    data object Failed : PictureState
    data class Ready(val bitmap: ImageBitmap) : PictureState
}

@Composable
private fun rememberPicture(file: File): PictureState {
    val state by produceState<PictureState>(PictureState.Loading, file) {
        value = withContext(Dispatchers.IO) { decodePicture(file) }?.let { PictureState.Ready(it.asImageBitmap()) } ?: PictureState.Failed
    }
    return state
}

/** The picture at [PICTURE_PX] at most on its long side; null when it cannot be read, or not in the memory there is. */
private fun decodePicture(file: File): Bitmap? = try {
    fun sampleOf(width: Int, height: Int): Int = generateSequence(1) { it * 2 }.first { max(width, height) / it <= PICTURE_PX }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        // Turns a photo upright by itself, and reads the HEIC of recent phones.
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ -> decoder.setTargetSampleSize(sampleOf(info.size.width, info.size.height)) }
    } else {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sampleOf(bounds.outWidth, bounds.outHeight) })
    }
} catch (_: IOException) {
    null
} catch (_: OutOfMemoryError) {
    null
}

private const val PICTURE_PX = 3000

/** The picture, whole at first; two fingers or two taps make it larger, then it moves under one. */
@Composable
internal fun PicturePreview(state: PictureState) {
    when (state) {
        PictureState.Loading -> PreviewLoading()
        PictureState.Failed -> PreviewFailed(stringResource(R.string.read_picture_failed))
        is PictureState.Ready -> {
            var zoom by remember(state) { mutableFloatStateOf(1f) }
            var moved by remember(state) { mutableStateOf(Offset.Zero) }
            var size by remember { mutableStateOf(IntSize.Zero) }
            fun move(to: Offset) {
                val x = size.width * (zoom - 1) / 2
                val y = size.height * (zoom - 1) / 2
                moved = Offset(to.x.coerceIn(-x, x), to.y.coerceIn(-y, y))
            }
            val hand = rememberTransformableState { change, pan, _ ->
                zoom = (zoom * change).coerceIn(1f, PREVIEW_ZOOM)
                move(moved + pan)
            }
            Image(
                state.bitmap,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize().onSizeChanged { size = it }
                    .pointerInput(state) {
                        detectTapGestures(onDoubleTap = {
                            zoom = if (zoom > 1f) 1f else 2.5f
                            move(Offset.Zero)
                        })
                    }
                    .transformable(hand)
                    .graphicsLayer {
                        scaleX = zoom
                        scaleY = zoom
                        translationX = moved.x
                        translationY = moved.y
                    }
                    .testTag("previewPicture"),
            )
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
