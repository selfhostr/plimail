package io.selfhostr.plimail.feature.contacts.phone

import android.accounts.AbstractAccountAuthenticator
import android.accounts.Account
import android.accounts.AccountAuthenticatorResponse
import android.accounts.AccountManager
import android.app.Service
import android.content.AbstractThreadedSyncAdapter
import android.content.ContentProviderClient
import android.content.Context
import android.content.Intent
import android.content.SyncResult
import android.os.Bundle
import android.os.IBinder
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.Module
import dagger.Provides
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import dagger.multibindings.IntoSet
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.network.BackgroundPass
import io.selfhostr.plimail.feature.contacts.ContactsRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

@EntryPoint
@InstallIn(SingletonComponent::class)
internal interface PhoneContactsEntryPoint {
    fun phone(): PhoneContacts
    fun contacts(): ContactsRepository
}

/**
 * When the phone's contacts follow: after a change made in the app or a pull on its list, when the app comes back on the screen,
 * and with the background work of the mail. Ordinary work, without a foreground service or a notification.
 */
object PhoneContactsWork {
    internal const val NAME = "phone-contacts"

    private fun deps(context: Context) = EntryPointAccessors.fromApplication(context.applicationContext, PhoneContactsEntryPoint::class.java)

    /** For the whole app, called once. What a sign-out erases is in `ForgetPerson`. */
    fun follow(context: Context, auth: StateFlow<AuthState>, scope: CoroutineScope) {
        val app = context.applicationContext
        scope.launch(Dispatchers.Default) {
            auth.map { it.shareOwner }.distinctUntilChanged().collectLatest { owner ->
                if (owner == null) return@collectLatest
                deps(app).phone().check()
                deps(app).contacts().refreshes.drop(1).collect { if (deps(app).phone().check()) now(app) }
            }
        }
    }

    /** The app is on the screen again: the permission or the account may be gone, or the contacts old. */
    fun resume(context: Context, scope: CoroutineScope) {
        scope.launch(Dispatchers.Default) { if (deps(context).phone().due()) now(context) }
    }

    fun now(context: Context) {
        deps(context).phone().asked = true
        enqueue(context)
    }

    internal fun enqueue(context: Context) {
        val request = OneTimeWorkRequestBuilder<PhoneContactsWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(NAME, ExistingWorkPolicy.KEEP, request)
    }
}

class PhoneContactsWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val phone = EntryPointAccessors.fromApplication(applicationContext, PhoneContactsEntryPoint::class.java).phone()
        var whole: Boolean
        do {
            phone.asked = false
            whole = phone.pass()
        } while (whole && phone.asked)
        // What is written is kept: the next try goes on from there.
        return if (whole || runAttemptCount >= TRIES) Result.success() else Result.retry()
    }

    private companion object {
        const val TRIES = 4
    }
}

@Module
@InstallIn(SingletonComponent::class)
internal object PhoneContactsModule {
    @Provides
    @IntoSet
    fun background(@ApplicationContext context: Context, phone: PhoneContacts): BackgroundPass = BackgroundPass {
        if (phone.due()) PhoneContactsWork.now(context)
    }
}

/**
 * The account of the phone that carries Plimail's contacts. It signs nobody in and holds no secret; « Ajouter un compte » in
 * Android's settings opens the app.
 */
class PhoneContactsAccountService : Service() {
    override fun onBind(intent: Intent?): IBinder? = Authenticator(this).iBinder

    private class Authenticator(private val context: Context) : AbstractAccountAuthenticator(context) {
        override fun addAccount(response: AccountAuthenticatorResponse?, accountType: String?, authTokenType: String?, requiredFeatures: Array<out String>?, options: Bundle?) =
            Bundle().apply { putParcelable(AccountManager.KEY_INTENT, context.packageManager.getLaunchIntentForPackage(context.packageName)) }

        override fun editProperties(response: AccountAuthenticatorResponse?, accountType: String?) = nothing()
        override fun confirmCredentials(response: AccountAuthenticatorResponse?, account: Account?, options: Bundle?) = nothing()
        override fun getAuthToken(response: AccountAuthenticatorResponse?, account: Account?, authTokenType: String?, options: Bundle?) = nothing()
        override fun getAuthTokenLabel(authTokenType: String?): String? = null
        override fun updateCredentials(response: AccountAuthenticatorResponse?, account: Account?, authTokenType: String?, options: Bundle?) = nothing()
        override fun hasFeatures(response: AccountAuthenticatorResponse?, account: Account?, features: Array<out String>?) =
            Bundle().apply { putBoolean(AccountManager.KEY_BOOLEAN_RESULT, false) }

        private fun nothing() = Bundle().apply {
            putInt(AccountManager.KEY_ERROR_CODE, AccountManager.ERROR_CODE_UNSUPPORTED_OPERATION)
            putString(AccountManager.KEY_ERROR_MESSAGE, "unsupported")
        }
    }
}

/** What makes the Contacts app know the account's contacts (res/xml/contacts.xml). A sync asked by Android is one of our passes. */
class PhoneContactsSyncService : Service() {
    override fun onBind(intent: Intent?): IBinder? = Adapter(applicationContext).syncAdapterBinder

    private class Adapter(context: Context) : AbstractThreadedSyncAdapter(context, false) {
        override fun onPerformSync(account: Account?, extras: Bundle?, authority: String?, provider: ContentProviderClient?, syncResult: SyncResult?) =
            PhoneContactsWork.now(context)
    }
}
