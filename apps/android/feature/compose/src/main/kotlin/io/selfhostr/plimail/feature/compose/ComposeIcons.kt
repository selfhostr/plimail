package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.graphics.vector.ImageVector
import io.selfhostr.plimail.core.designsystem.PlimailIcons
import io.selfhostr.plimail.core.designsystem.Symbols

/** The icons of this screen: Material Symbols (retour 89). */
internal object ComposeIcons {
    val Chevron: ImageVector get() = Symbols.ExpandMore
    val Attach: ImageVector get() = Symbols.AttachFile
    val Photo: ImageVector get() = Symbols.PhotoCamera
    val Format: ImageVector get() = Symbols.TextFormat
    val Italic: ImageVector get() = Symbols.FormatItalic
    val List: ImageVector get() = Symbols.FormatListBulleted
    val Options: ImageVector get() = Symbols.MoreHoriz
    val Close: ImageVector get() = Symbols.Close
    val Assistant: ImageVector get() = PlimailIcons.Sparkles
    val File: ImageVector get() = Symbols.Draft
}
