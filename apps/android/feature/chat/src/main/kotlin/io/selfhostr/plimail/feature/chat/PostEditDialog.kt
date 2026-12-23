package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme

/**
 * The editor of the open post: its title (only when the server gives the title back) and its content. What is typed
 * stays on any failure. When somebody changed the post since it was opened, the user sees that plainly and chooses:
 * the new version, or their text saved over it.
 */
@Composable
internal fun PostEditDialog(edit: PostEdit, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    val conflict = edit.newer != null
    AlertDialog(
        onDismissRequest = { if (!edit.saving) actions.cancelPostEdit() },
        title = { Text(stringResource(R.string.chat_post_edit)) },
        text = {
            Column(Modifier.fillMaxWidth().heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
                if (edit.titleEditable) {
                    OutlinedTextField(
                        value = edit.title,
                        onValueChange = actions::onPostEditTitle,
                        label = { Text(stringResource(R.string.chat_post_title_label)) },
                        singleLine = true,
                        enabled = !edit.saving,
                        modifier = Modifier.fillMaxWidth().testTag("postEditTitle"),
                    )
                }
                OutlinedTextField(
                    value = edit.text,
                    onValueChange = actions::onPostEditText,
                    label = { Text(stringResource(R.string.chat_post_text_label)) },
                    minLines = 4,
                    enabled = !edit.saving,
                    modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("postEditText"),
                )
                val message = when {
                    conflict -> stringResource(R.string.chat_post_edit_conflict)
                    edit.problem != null -> stringResource(edit.problem.message)
                    edit.error != null -> stringResource(edit.error.message)
                    else -> null
                }
                if (message != null) {
                    Text(message, style = TextStyle(fontSize = 14.sp), color = colors.warningInk, modifier = Modifier.padding(top = 8.dp).testTag("postEditProblem"))
                }
            }
        },
        confirmButton = {
            if (conflict) {
                TextButton(onClick = actions::overwriteNewerPost, modifier = Modifier.testTag("postEditOverwrite")) { Text(stringResource(R.string.chat_post_edit_overwrite)) }
            } else {
                TextButton(onClick = actions::savePostEdit, enabled = !edit.saving, modifier = Modifier.testTag("postEditSave")) { Text(stringResource(R.string.chat_edit_save_short)) }
            }
        },
        dismissButton = {
            if (conflict) {
                TextButton(onClick = actions::useNewerPost, modifier = Modifier.testTag("postEditNewer")) { Text(stringResource(R.string.chat_post_edit_newer)) }
            } else {
                TextButton(onClick = actions::cancelPostEdit, enabled = !edit.saving) { Text(stringResource(R.string.chat_cancel)) }
            }
        },
    )
}
