package io.selfhostr.plimail.feature.login

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.SecondaryButton

/**
 * Stub of the QR sign-in (flow A of #49: the web shows a pairing code, the phone scans it and exchanges it for
 * a device token, contract in #428). The camera and the `auth.qrPair*` calls come in their own PR.
 */
@Composable
fun QrScanScreen(onBack: () -> Unit) {
    AuthFrame {
        Text(stringResource(R.string.qr_title), style = MaterialTheme.typography.headlineSmall)
        Text(stringResource(R.string.qr_hint), style = MaterialTheme.typography.bodyMedium, color = PlimailTheme.colors.ink2)
        SecondaryButton(stringResource(R.string.back_to_login), onClick = onBack)
    }
}
