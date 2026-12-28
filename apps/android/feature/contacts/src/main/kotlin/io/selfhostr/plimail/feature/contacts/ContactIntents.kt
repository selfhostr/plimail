package io.selfhostr.plimail.feature.contacts

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * Hands an address or a number to the apps of the phone: `mailto:` (Plimail's own composer, no chooser) and `tel:` (the dialer, without placing the call). False when no app takes it.
 */
internal object ContactIntents {
    fun mailUri(address: String): Uri = Uri.fromParts("mailto", address.trim(), null)

    /** Spaces and dashes are dropped; `+` and digits stay. */
    fun telUri(number: String): Uri = Uri.fromParts("tel", number.filter { it.isDigit() || it == '+' || it == '*' || it == '#' }, null)

    fun mail(context: Context, address: String): Boolean = start(context, Intent(Intent.ACTION_SENDTO, mailUri(address)).setPackage(context.packageName))

    fun call(context: Context, number: String): Boolean = start(context, Intent(Intent.ACTION_DIAL, telUri(number)))

    private fun start(context: Context, intent: Intent): Boolean = try {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}
