package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.AvatarRow
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space

/** A member of the organisation with no conversation yet, in « Personnes »: a tap opens the message field. */
@Composable
internal fun MemberRow(member: ChatMember, opening: Boolean, last: Boolean, photo: String?, status: ChatStatus?, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).padding(start = AvatarRow.start, end = 20.dp).testTag("person-${member.id}"),
        horizontalArrangement = Arrangement.spacedBy(AvatarRow.gap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChatAvatar(initialOf(member.label), size = AvatarRow.avatar.value.toInt(), photoPath = photo, status = status, userId = member.id)
        Box(Modifier.weight(1f).heightIn(min = AvatarRow.minHeight), contentAlignment = Alignment.CenterStart) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.s6)) {
                Column(Modifier.weight(1f)) {
                    Text(member.label, style = TextStyle(fontSize = 16.sp), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (opening) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.ink2)
            }
            if (!last) RowDivider(Modifier.align(Alignment.BottomCenter))
        }
    }
}
