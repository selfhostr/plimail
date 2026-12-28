package io.selfhostr.plimail.core.push

import io.selfhostr.plimail.core.ui.appLocale
import android.content.Context
import android.content.pm.PackageManager
import retrofit2.Retrofit
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object PushModule {
    @Provides
    @Singleton
    fun pushStore(@ApplicationContext context: Context): PushStore = KeystorePushStore(context)

    @Provides
    @Singleton
    fun fcmTokens(@ApplicationContext context: Context): FcmTokens = FirebaseFcmTokens(context)

    @Provides
    @Singleton
    fun relayClient(): PushRelayClient = PushRelayClient()

    @Provides
    fun pushDeviceApi(retrofit: Retrofit): PushDeviceApi = retrofit.create(PushDeviceApi::class.java)

    @Provides
    fun chatNotifier(@ApplicationContext context: Context): ChatNotifier = ChatNotifier(context)

    @Provides
    fun notifier(@ApplicationContext context: Context): NewMailNotifier = NewMailNotifier(context)

    @Provides
    fun reminderNotifier(@ApplicationContext context: Context): ReminderPushNotifier = ReminderPushNotifier(context)

    @Provides
    fun appInfo(@ApplicationContext context: Context): PushAppInfo {
        val version = try {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName
        } catch (_: PackageManager.NameNotFoundException) {
            null
        }
        return PushAppInfo(version?.takeIf { it.isNotBlank() }?.take(32) ?: "0", PushAppInfo.localeTag(appLocale()))
    }
}
