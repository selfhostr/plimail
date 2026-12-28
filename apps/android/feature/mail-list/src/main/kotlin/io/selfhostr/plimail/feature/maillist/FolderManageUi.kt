package io.selfhostr.plimail.feature.maillist

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BasicAlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme

/**
 * The dialogs and the sheet of « Boîtes » that create, rename, move and delete a folder (iOS `MailboxesSheet`: its
 * name alert, its delete confirmation and `MoveFolderSheet`).
 */
@Composable
internal fun FolderManageHost(manage: FolderManage?, actions: MailboxesActions) {
    when (manage) {
        null -> Unit
        is FolderManage.Name -> NameDialog(manage, actions)
        is FolderManage.Delete -> DeleteDialog(manage, actions)
        is FolderManage.Move -> MoveFolderSheet(manage, actions)
    }
}

@Composable
private fun DialogButton(text: String, onClick: () -> Unit, strong: Boolean = false, danger: Boolean = false) {
    val colors = PlimailTheme.colors
    TextButton(onClick = onClick) {
        Text(
            text,
            style = TextStyle(fontSize = 15.sp, fontWeight = if (strong) FontWeight.SemiBold else FontWeight.Normal),
            color = if (danger) colors.warningInk else colors.info,
        )
    }
}

/** « Nouveau dossier », « Nouveau sous-dossier de « Projets » » or « Renommer « Projets » »: the name, checked before it goes. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NameDialog(name: FolderManage.Name, actions: MailboxesActions) {
    BasicAlertDialog(onDismissRequest = actions::dismissManage) { NameCard(name, actions) }
}

/**
 * The card of [NameDialog], as Material's alert lays it out (title, field, buttons at the end). Apart from its window
 * so that the JVM screenshots can draw it: a text field in a dialog window never lets Robolectric go idle.
 */
@Composable
internal fun NameCard(name: FolderManage.Name, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    val rename = name.rename
    val start = rename?.leaf.orEmpty()
    var text by rememberSaveable(name.accountId, name.parent?.path, rename?.path) { mutableStateOf(start) }
    val title = when {
        rename != null -> stringResource(R.string.folder_rename_title, folderLabel(rename.kind))
        name.parent != null -> stringResource(R.string.folder_create_in_title, folderLabel(name.parent.kind))
        else -> stringResource(R.string.folder_create_title)
    }
    val error = when (name.error) {
        null -> null
        FolderNameError.Empty -> stringResource(R.string.folder_name_required)
        FolderNameError.TooLong -> stringResource(R.string.folder_name_too_long)
        FolderNameError.Invalid -> stringResource(R.string.folder_name_invalid)
        FolderNameError.Exists -> stringResource(R.string.folder_error_exists)
    }
    val submit = { actions.submitName(text) }
    Surface(shape = RoundedCornerShape(28.dp), color = colors.surfaceRaised, modifier = Modifier.widthIn(max = 560.dp)) {
        Column(Modifier.padding(24.dp)) {
            Text(title, style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold), color = colors.ink)
            Column(Modifier.padding(top = 16.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = text,
                    onValueChange = {
                        text = it
                        actions.clearNameError()
                    },
                    placeholder = { Text(stringResource(R.string.folder_name), color = colors.ink3) },
                    singleLine = true,
                    isError = error != null,
                    textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.surface2,
                        unfocusedContainerColor = colors.surface2,
                        unfocusedBorderColor = colors.lineStrong,
                        focusedBorderColor = colors.ink2,
                        errorBorderColor = colors.warning,
                        errorContainerColor = colors.surface2,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                when {
                    error != null -> Text(error, style = TextStyle(fontSize = 14.sp), color = colors.warningInk)
                    rename == null -> Text(stringResource(R.string.folder_nested_hint), style = TextStyle(fontSize = 14.sp), color = colors.ink2)
                }
            }
            Row(Modifier.align(Alignment.End), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                DialogButton(stringResource(R.string.mail_cancel), actions::dismissManage)
                DialogButton(stringResource(if (rename == null) R.string.folder_create_submit else R.string.folder_rename_submit), submit, strong = true)
            }
        }
    }
}

/** « Supprimer le dossier « Projets » ? »: the folder and its mail go for good; its subfolders stay. */
@Composable
private fun DeleteDialog(delete: FolderManage.Delete, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    AlertDialog(
        onDismissRequest = actions::dismissManage,
        containerColor = colors.surfaceRaised,
        title = {
            Text(
                stringResource(R.string.folder_delete_title, folderLabel(delete.folder.kind)),
                style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
            )
        },
        text = {
            val body = stringResource(R.string.folder_delete_body)
            Text(
                if (delete.subfolders > 0) body + " " + stringResource(R.string.folder_delete_body_sub, delete.subfolders) else body,
                style = TextStyle(fontSize = 15.sp),
                color = colors.ink2,
            )
        },
        confirmButton = { DialogButton(stringResource(R.string.folder_delete_confirm), actions::confirmDelete, strong = true, danger = true) },
        dismissButton = { DialogButton(stringResource(R.string.mail_cancel), actions::dismissManage) },
    )
}

/** « Déplacer « Projets » vers »: the top of the account, then every folder the server would take it under. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MoveFolderSheet(move: FolderManage.Move, actions: MailboxesActions) {
    val colors = PlimailTheme.colors
    ModalBottomSheet(onDismissRequest = actions::dismissManage, containerColor = colors.canvas) {
        Column(Modifier.fillMaxWidth()) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                Box(
                    Modifier.align(Alignment.CenterStart).heightIn(min = 48.dp).widthIn(min = 48.dp)
                        .clickable(role = Role.Button, onClick = actions::dismissManage),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(stringResource(R.string.mail_cancel), style = TextStyle(fontSize = 15.sp), color = colors.info)
                }
                Text(
                    stringResource(R.string.folder_move_title, folderLabel(move.folder.kind)),
                    style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 72.dp).semantics { heading() },
                )
            }
            if (move.choices.isEmpty()) {
                EmptyState(stringResource(R.string.folder_move_none), null, Modifier.fillMaxWidth())
            } else {
                val shape = RoundedCornerShape(14.dp)
                Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                    Column(Modifier.fillMaxWidth().clip(shape).background(colors.surfaceRaised).border(1.dp, colors.line, shape)) {
                        move.choices.forEachIndexed { i, choice ->
                            Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { actions.moveTo(choice.parentPath) }) {
                                Box(
                                    Modifier.fillMaxWidth().heightIn(min = 48.dp)
                                        .padding(start = 14.dp + 16.dp * choice.depth.coerceAtMost(4), end = 14.dp),
                                    contentAlignment = Alignment.CenterStart,
                                ) {
                                    Text(
                                        choice.kind?.let { folderLabel(it) } ?: stringResource(R.string.folder_move_root, move.email),
                                        style = TextStyle(fontSize = 16.sp),
                                        color = colors.ink,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                if (i < move.choices.lastIndex) RowDivider()
                            }
                        }
                    }
                    Spacer(Modifier.height(16.dp))
                }
            }
        }
    }
}
