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

/** Placeholder after sign-in, until the mail list screen lands. */
@Composable
fun HomeScreen(
    username: String,
    server: String,
    onSignOut: () -> Unit,
    onOpenAgenda: () -> Unit = {},
    onContacts: () -> Unit = {},
    onSettings: () -> Unit = {},
) {
    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier.safeDrawingPadding().padding(Space.s12),
            verticalArrangement = Arrangement.spacedBy(Space.s6),
        ) {
            Text(stringResource(R.string.home_title), style = MaterialTheme.typography.headlineSmall)
            Text(stringResource(R.string.home_signed_in, username, server), style = MaterialTheme.typography.bodyMedium)
            Text(stringResource(R.string.home_next), style = MaterialTheme.typography.bodyMedium, color = PlimailTheme.colors.ink2)
            SecondaryButton(stringResource(R.string.home_agenda), onClick = onOpenAgenda)
            SecondaryButton(stringResource(R.string.home_contacts), onClick = onContacts)
            SecondaryButton(stringResource(R.string.home_settings), onClick = onSettings)
            SecondaryButton(stringResource(R.string.home_sign_out), onClick = onSignOut)
        }
    }
}
