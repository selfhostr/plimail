package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Stable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics

/**
 * The user's own button at the start of every tab's header (Courrier, Agenda, Messagerie): their chat photo, else their
 * initial, with the dot of their status. The app builds one above the NavHost, where the chat's profile lives; a
 * feature, which cannot depend on another, only draws [ProfileButton].
 */
@Stable
class ProfileEntry(
    /** What a screen reader says of the button. */
    val label: String,
    /** Opens the Profil screen. */
    val onOpen: () -> Unit,
    /** The avatar, [size] dp wide. */
    val avatar: @Composable (size: Int) -> Unit,
)

/** Null (previews, a screen outside the app) draws no button. */
val LocalProfileEntry = staticCompositionLocalOf<ProfileEntry?> { null }

/** Whether the avatar being drawn may show the user's chat photo: only the Messagerie tab says so, every other place draws the initial. */
val LocalChatPhoto = staticCompositionLocalOf { false }

/**
 * The 48 dp touch target of the header's profile button, its avatar 30 dp wide. The chat photo shows only when
 * [chatPhoto] is set, which only the Messagerie tab does.
 */
@Composable
fun ProfileButton(modifier: Modifier = Modifier, chatPhoto: Boolean = false) {
    val entry = LocalProfileEntry.current ?: return
    Box(
        modifier.size(Size.touch).clickable(role = Role.Button, onClickLabel = entry.label, onClick = entry.onOpen)
            .semantics { contentDescription = entry.label }.testTag("profileButton"),
        contentAlignment = Alignment.Center,
    ) { CompositionLocalProvider(LocalChatPhoto provides chatPhoto) { entry.avatar(if (chatPhoto) CHAT_AVATAR else PROFILE_AVATAR) } }
}

private const val PROFILE_AVATAR = 30

/** In Messagerie, where a decoration goes around it and must stay on screen. */
private const val CHAT_AVATAR = 28
