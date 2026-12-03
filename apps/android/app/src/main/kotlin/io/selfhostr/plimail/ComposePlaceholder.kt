package io.selfhostr.plimail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SecondaryButton
import io.selfhostr.plimail.core.designsystem.Space
import kotlinx.serialization.Serializable

/**
 * Where the reader's Répondre, Répondre à tous and Transférer go until the composer (`feature/compose`)
 * lands: [mode] is a `ComposeMode` name, [messageId] the message answered or forwarded.
 */
@Serializable
data class ComposePlaceholderDestination(val mode: String, val messageId: String)

@Composable
fun ComposePlaceholderScreen(onBack: () -> Unit) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(modifier = Modifier.safeDrawingPadding().padding(Space.s12), verticalArrangement = Arrangement.spacedBy(Space.s6)) {
            Text(stringResource(R.string.compose_placeholder_title), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.compose_placeholder_text), style = MaterialTheme.typography.bodyMedium, color = PlimailTheme.colors.ink2)
            SecondaryButton(stringResource(R.string.compose_placeholder_back), onClick = onBack)
        }
    }
}
