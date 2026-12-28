package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme

/** The addresses of the animated emoji's notice (CC BY 4.0: attribution, licence link, indication of changes). */
internal const val EMOJI_SOURCE_URL = "https://googlefonts.github.io/noto-emoji-animation/"
internal const val EMOJI_LICENCE_URL = "https://creativecommons.org/licenses/by/4.0/legalcode"

/** Réglages > À propos: the attribution the licence of the animated emoji asks for. */
@Composable
fun AboutScreen(onBack: () -> Unit) {
    val colors = PlimailTheme.colors
    val links = LocalUriHandler.current
    SettingsSubScreen(stringResource(R.string.settings_about), onBack = onBack) {
        Column(Modifier.padding(horizontal = 16.dp).testTag("aboutScreen"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(R.string.about_emoji_title),
                style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                modifier = Modifier.semantics { heading() },
            )
            Text(stringResource(R.string.about_emoji_credit), style = TextStyle(fontSize = 14.sp), color = colors.ink)
            Text(stringResource(R.string.about_emoji_changes), style = TextStyle(fontSize = 14.sp), color = colors.ink2)
            Text(stringResource(R.string.about_emoji_source), style = TextStyle(fontSize = 13.sp), color = colors.ink2)
            TextButton(onClick = { links.openUri(EMOJI_SOURCE_URL) }) { Text(stringResource(R.string.about_emoji_source_link)) }
            TextButton(onClick = { links.openUri(EMOJI_LICENCE_URL) }) { Text(stringResource(R.string.about_emoji_licence_link)) }
        }
    }
}
