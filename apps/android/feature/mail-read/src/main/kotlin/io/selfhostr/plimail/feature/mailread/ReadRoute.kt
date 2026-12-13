package io.selfhostr.plimail.feature.mailread

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.io.File

@Composable
fun ReadRoute(onBack: () -> Unit, onCompose: (ComposeMode, String, String?) -> Unit, viewModel: ReadViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val back by rememberUpdatedState(onBack)
    val compose by rememberUpdatedState(onCompose)
    LaunchedEffect(viewModel) {
        viewModel.events.collect { event ->
            when (event) {
                ReadEvent.Close -> back()
                is ReadEvent.Compose -> compose(event.mode, event.messageId, event.text)
                is ReadEvent.OpenLink -> if (!context.openLink(event.url)) viewModel.noApp()
                is ReadEvent.OpenFile -> if (!context.openFile(event.file, event.type, event.share)) viewModel.noApp()
            }
        }
    }
    val actions = remember(viewModel) {
        object : ReadActions {
            override fun back() = back()
            override fun retry() = viewModel.load()
            override fun toggleExpanded(id: String) = viewModel.toggleExpanded(id)
            override fun toggleDetails(id: String) = viewModel.toggleDetails(id)
            override fun retryBody(id: String) = viewModel.retryBody(id)
            override fun showImages(id: String) = viewModel.showImages(id)
            override fun openAttachment(id: String, attachment: Attachment) = viewModel.openAttachment(id, attachment)
            override fun shareAttachment(id: String, attachment: Attachment) = viewModel.openAttachment(id, attachment, share = true)
            override fun archive() = viewModel.archive()
            override fun delete() = viewModel.delete()
            override fun openMove() = viewModel.openMove()
            override fun closeMove() = viewModel.closeMove()
            override fun moveTo(path: String) = viewModel.moveTo(path)
            override fun moveToAccount(accountId: String, path: String) = viewModel.moveToAccount(accountId, path)
            override fun compose(mode: ComposeMode) = viewModel.compose(mode)
            override fun replyWith(text: String) = viewModel.replyWith(text)
            override fun toggleFlag() = viewModel.toggleFlag()
            override fun markUnread() = viewModel.markUnread()
            override fun markSpam() = viewModel.markSpam()
            override fun markHam() = viewModel.markHam()
            override fun openLabels() = viewModel.openLabels()
            override fun closeLabels() = viewModel.closeLabels()
            override fun applyLabels(add: List<String>, remove: List<String>) = viewModel.applyLabels(add, remove)
            override fun askUnsubscribe() = viewModel.askUnsubscribe()
            override fun confirmUnsubscribe() = viewModel.confirmUnsubscribe()
            override fun dismissUnsubscribe() = viewModel.dismissUnsubscribe()
            override fun confirmLink() = viewModel.confirmLink()
            override fun dismissLink() = viewModel.dismissLink()
            override fun dismissNotice() = viewModel.dismissNotice()
        }
    }
    val renderBody: BodyRenderer = { id, body -> MessageBodyView(id, body, viewModel.bodyResources, onLink = viewModel::onLink) }
    ReadScreen(state, actions, renderBody)
}

/** The browser (or the mail or phone app), never inside Plimail. */
private fun Context.openLink(url: String): Boolean = try {
    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
} catch (_: ActivityNotFoundException) {
    false
}

/** Hands the downloaded file to the app the user picks (to view it, or to share it), read only, through the FileProvider. */
private fun Context.openFile(file: File, type: String, share: Boolean): Boolean = try {
    val uri = FileProvider.getUriForFile(this, "$packageName.attachments", file)
    val mime = type.substringBefore(';').trim().lowercase().ifEmpty { "application/octet-stream" }
    val view = if (share) {
        Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    } else {
        Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    startActivity(Intent.createChooser(view, file.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
    true
} catch (_: ActivityNotFoundException) {
    false
} catch (_: IllegalArgumentException) {
    false
}
