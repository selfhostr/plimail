package io.selfhostr.plimail.feature.maillist

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.feature.maillist.data.TreeEntry
import io.selfhostr.plimail.feature.maillist.data.folderTree
import io.selfhostr.plimail.feature.maillist.data.toggleFolder
import io.selfhostr.plimail.feature.maillist.data.visibleFolders

private val Indent = 24.dp

/** What a row takes beside its indentation and its name: margins, glyph, count, chevron. */
private val RowChrome = 140.dp

/** The width a name keeps, at the default font size. */
private val NameWidth = 100.dp

/**
 * The indentation per level: 24 dp, less when the deepest row on screen ([depth]) would leave its name too little
 * room. The same for every row, so the guide lines stay under each other.
 */
internal fun indentStep(depth: Int, screenWidth: Dp, fontScale: Float): Dp {
    if (depth <= 0) return Indent
    val room = screenWidth - RowChrome - NameWidth * fontScale
    return (room / depth).coerceIn(4.dp, Indent)
}

@Composable
internal fun rememberIndentStep(depth: Int): Dp {
    val density = LocalDensity.current
    val width = with(density) { LocalWindowInfo.current.containerSize.width.toDp() }
    return indentStep(depth, width, density.fontScale)
}

/** « Ouvert » or « Fermé », as TalkBack says it. */
@Composable
internal fun expandedState(expanded: Boolean): String =
    stringResource(if (expanded) R.string.folder_tree_expanded else R.string.folder_tree_collapsed)

/** The chevron of a row that opens in place: a quarter turn when open. */
@Composable
internal fun Chevron(expanded: Boolean) {
    val turn by animateFloatAsState(if (expanded) 90f else 0f, label = "chevron")
    Icon(Symbols.ChevronRight, contentDescription = null, tint = PlimailTheme.colors.ink2, modifier = Modifier.size(20.dp).rotate(turn))
}

/**
 * A folder's row in a tree: a guide line per ancestor, the glyph, the name on one line, the unread count and, when it
 * has subfolders, the chevron that opens them ([onToggle]).
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun FolderTreeRow(
    name: String,
    depth: Int,
    step: Dp,
    hasChildren: Boolean,
    expanded: Boolean,
    onClick: () -> Unit,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    count: Int = 0,
    selected: Boolean = false,
    /** A folder that holds no mail: greyed. */
    dimmed: Boolean = false,
    enabled: Boolean = true,
    onLongClick: (() -> Unit)? = null,
) {
    val colors = PlimailTheme.colors
    val level = stringResource(R.string.folder_tree_level, depth + 1)
    val state = if (hasChildren) "$level, ${expandedState(expanded)}" else level
    val guide = colors.selectedLine
    Row(
        modifier.padding(horizontal = 8.dp).fillMaxWidth().heightIn(min = 44.dp).clip(RoundedCornerShape(10.dp))
            .background(if (selected) colors.selected else Color.Transparent)
            .drawBehind {
                repeat(depth) { i ->
                    val x = (12.dp + step * i + min(10.dp, step / 2)).toPx()
                    drawLine(guide, Offset(x, 0f), Offset(x, size.height), 1.dp.toPx())
                }
            }
            .combinedClickable(enabled = enabled, role = Role.Button, onClick = onClick, onLongClick = onLongClick)
            .semantics {
                this.selected = selected
                stateDescription = state
                if (hasChildren) {
                    val toggle = {
                        onToggle()
                        true
                    }
                    if (expanded) collapse(action = toggle) else expand(action = toggle)
                }
            }
            .padding(start = 12.dp + step * depth),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Box(Modifier.width(20.dp), contentAlignment = Alignment.Center) {
                Icon(icon, contentDescription = null, tint = if (selected) colors.ink else colors.ink2, modifier = Modifier.size(20.dp))
            }
            Spacer(Modifier.width(12.dp))
        }
        Text(
            name,
            style = TextStyle(fontSize = 15.sp, fontWeight = if (selected || expanded) FontWeight.SemiBold else FontWeight.Normal),
            color = if (dimmed) colors.ink2 else colors.ink,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).padding(vertical = 4.dp),
        )
        if (count > 0) Text(count.toString(), style = TextStyle(fontSize = 13.sp), color = colors.ink2, modifier = Modifier.padding(start = 8.dp))
        if (hasChildren) {
            val label = stringResource(if (expanded) R.string.folder_tree_close else R.string.folder_tree_open, name)
            Box(
                Modifier.width(48.dp).height(44.dp).clickable(role = Role.Button, onClick = onToggle)
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                Chevron(expanded)
            }
        } else {
            Spacer(Modifier.width(48.dp))
        }
    }
}

/** A folder offered by a « Déplacer vers » picker. */
data class PickFolder(val path: String, val delimiter: String?, val label: String, val special: Boolean)

/**
 * The folders of one account in a « Déplacer vers » picker, as the same tree as « Boîtes », every folder closed. A
 * parent that cannot take the mail (left out of [folders]) only opens.
 */
@Composable
fun FolderPickerTree(folders: List<PickFolder>, modifier: Modifier = Modifier, icon: ImageVector? = null, onPick: (PickFolder) -> Unit) {
    val tree = remember(folders) { folderTree(folders.map { TreeEntry(it.path, it.delimiter, 0, it.special, it) }) }
    var open by remember(folders) { mutableStateOf(emptySet<String>()) }
    val rows = visibleFolders(tree, open)
    val step = rememberIndentStep(rows.maxOfOrNull { it.depth } ?: 0)
    val inbox = stringResource(R.string.folder_inbox)
    Column(modifier.fillMaxWidth()) {
        rows.forEach { (node, depth) ->
            val folder = node.value
            val toggle = { open = toggleFolder(tree, open, node.path) }
            FolderTreeRow(
                name = folder?.label ?: if (node.path.equals("INBOX", ignoreCase = true)) inbox else node.name,
                depth = depth,
                step = step,
                hasChildren = node.children.isNotEmpty(),
                expanded = node.path in open,
                onClick = { if (folder != null) onPick(folder) else toggle() },
                onToggle = toggle,
                icon = icon,
                dimmed = folder == null,
            )
        }
    }
}
