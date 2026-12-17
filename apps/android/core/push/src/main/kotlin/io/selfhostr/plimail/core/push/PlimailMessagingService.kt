package io.selfhostr.plimail.core.push

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import javax.inject.Inject

/**
 * FCM's entry point. The relay sends data-only messages whose `p` is the instance's `aes128gcm` ciphertext,
 * base64url: decrypted here with this install's keys, then shown. Both callbacks run on FCM's own background
 * thread, which may block.
 */
@AndroidEntryPoint
class PlimailMessagingService : FirebaseMessagingService() {
    @Inject
    lateinit var registrar: PushRegistrar

    @Inject
    lateinit var notifier: NewMailNotifier

    @Inject
    lateinit var chatNotifier: ChatNotifier

    override fun onNewToken(token: String) {
        runBlocking {
            withTimeoutOrNull(TOKEN_TIMEOUT_MS) {
                runCatching { registrar.onNewToken(token) }
                    .onFailure { Log.w(TAG, "push: registration with the new FCM token failed (${it.javaClass.simpleName})") }
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val ciphertext = message.data[CIPHERTEXT_KEY] ?: return
        val keys = registrar.decryptionKeys() ?: return
        val plain = try {
            WebPush.decrypt(unb64url(ciphertext), keys)
        } catch (e: WebPushException) {
            // Never the payload in the log; keys replaced since the instance encrypted it, most likely.
            Log.w(TAG, "push: undecryptable message (${e.message})")
            null
        } catch (e: IllegalArgumentException) {
            Log.w(TAG, "push: message not base64url")
            null
        } ?: return
        // A team chat message, or (as before) new mail; any other type is a later payload this app does not know.
        ChatMessagePayload.parse(plain)?.let { return chatNotifier.show(it, registrar.preview()) }
        val mail = NewMailPayload.parse(plain) ?: return
        notifier.show(mail, registrar.preview())
    }

    private companion object {
        const val TAG = "PlimailPush"

        /** `CIPHERTEXT_KEY` of apps/push-relay/src/providers/types.ts. */
        const val CIPHERTEXT_KEY = "p"
        const val TOKEN_TIMEOUT_MS = 20_000L
    }
}
