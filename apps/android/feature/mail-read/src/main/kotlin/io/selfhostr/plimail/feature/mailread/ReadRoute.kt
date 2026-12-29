package io.selfhostr.plimail.feature.mailread

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun ReadRoute(
    onBack: () -> Unit,
    onCompose: (ComposeMode, String, String?) -> Unit,
    onPrepareMail: (String, String, List<String>) -> Unit = { _, _, _ -> },
    viewModel: ReadViewModel = hiltViewModel(),
) {
    val prepareMail by rememberUpdatedState(onPrepareMail)
    val state by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val back by rememberUpdatedState(onBack)
    val compose by rememberUpdatedState(onCompose)
    // The attachment shown over the mail; a file no app opens, offered to be saved; the file being saved.
    var preview by remember { mutableStateOf<Pair<ReadEvent.OpenFile, PreviewKind>?>(null) }
    var noApp by remember { mutableStateOf<ReadEvent.OpenFile?>(null) }
    var saving by remember { mutableStateOf<File?>(null) }
    val scope = rememberCoroutineScope()
    val saver = rememberLauncherForActivityResult(SaveAttachment()) { target ->
        val file = saving
        saving = null
        if (target != null && file != null) {
            scope.launch { viewModel.saved(withContext(Dispatchers.IO) { context.copyAttachment(file, target) }) }
        }
    }
    val save = { event: ReadEvent.OpenFile ->
        saving = event.file
        saver.launch(SaveRequest(event.file.name, attachmentMime(event.type, event.file.name)))
    }
    val open = { event: ReadEvent.OpenFile, share: Boolean, elsewhere: Boolean ->
        when (val outcome = context.openAttachment(event.file, event.type, share, elsewhere)) {
            OpenOutcome.Chooser -> Unit
            is OpenOutcome.Preview -> preview = event to outcome.kind
            OpenOutcome.OfferSave -> noApp = event
        }
    }
    LaunchedEffect(viewModel) {
        viewModel.events.collect { event ->
            when (event) {
                ReadEvent.Close -> back()
                is ReadEvent.Compose -> compose(event.mode, event.messageId, event.text)
                is ReadEvent.PrepareMail -> prepareMail(event.mailto, event.accountId, event.recipients)
                is ReadEvent.OpenLink -> if (!context.openLink(event.url)) viewModel.noApp()
                is ReadEvent.OpenFile -> open(event, false, false)
            }
        }
    }
    val actions = remember(viewModel) {
        object : ReadActions {
            override fun back() = back()
            override fun retry() = viewModel.load()
            override fun select(id: String) = viewModel.select(id)
            override fun retryBody(id: String) = viewModel.retryBody(id)
            override fun showImages(id: String) = viewModel.showImages(id)
            override fun openAttachment(id: String, attachment: Attachment) = viewModel.openAttachment(id, attachment)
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
            override fun notPromotion() = viewModel.notPromotion()
            override fun undoNotPromotion() = viewModel.undoNotPromotion()
            override fun confirmLink() = viewModel.confirmLink()
            override fun dismissLink() = viewModel.dismissLink()
            override fun dismissNotice() = viewModel.dismissNotice()
        }
    }
    val renderBody: BodyRenderer = { id, body -> MessageBodyView(id, body, viewModel.bodyResources, onLink = viewModel::onLink) }
    ReadScreen(state, actions, renderBody, viewModel.favicons, invitationCard = { id -> InvitationCard(id) })
    preview?.let { (event, kind) ->
        FilePreviewDialog(event.file, kind, onOpenWith = { open(event, false, true) }, onShare = { open(event, true, false) }, onDismiss = { preview = null })
    }
    noApp?.let { event ->
        NoAppDialog(event.file.name, onSave = { noApp = null; save(event) }, onDismiss = { noApp = null })
    }
}

/** The browser (or the phone app); a mailto: link goes straight to Plimail's own composer, no chooser. */
private fun Context.openLink(url: String): Boolean = try {
    val view = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (url.startsWith("mailto:", ignoreCase = true)) view.setPackage(packageName)
    startActivity(view)
    true
} catch (_: ActivityNotFoundException) {
    false
}
