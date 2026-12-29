package io.selfhostr.plimail.core.network

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.AiApi
import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.api.endpoints.ContactsApi
import io.selfhostr.plimail.api.endpoints.LabelsApi
import io.selfhostr.plimail.api.endpoints.BlockListApi
import io.selfhostr.plimail.api.endpoints.MailApi
import io.selfhostr.plimail.api.endpoints.PromotionsApi
import io.selfhostr.plimail.api.endpoints.MailSendApi
import io.selfhostr.plimail.api.endpoints.NotificationsApi
import io.selfhostr.plimail.api.endpoints.OauthApi
import io.selfhostr.plimail.api.endpoints.PushApi
import io.selfhostr.plimail.api.endpoints.SearchApi
import io.selfhostr.plimail.api.endpoints.SenderFaviconsApi
import io.selfhostr.plimail.api.endpoints.AutoreplyApi
import io.selfhostr.plimail.api.endpoints.RulesApi
import io.selfhostr.plimail.api.endpoints.SieveApi
import io.selfhostr.plimail.api.endpoints.SignaturesApi
import io.selfhostr.plimail.api.endpoints.SyncApi
import io.selfhostr.plimail.api.endpoints.SystemApi
import io.selfhostr.plimail.api.endpoints.TasksApi
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import java.io.File
import javax.inject.Singleton

/** The generated APIs, one per tag of `apiTags` in `core/network/build.gradle.kts`. */
@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {
    /** The largest JSON answer read without the user asking for it: two at a time must fit in the memory of a small phone. */
    private const val MAX_BACKGROUND_ANSWER = 10L * 1024 * 1024

    /** Thousands of events: an event that repeats every minute gives more, which would end the process as it is read. */
    private const val MAX_CALENDAR_ANSWER = 8L * 1024 * 1024

    @Provides
    @Singleton
    fun okHttp(current: CurrentServer, user: UserRequests): OkHttpClient =
        PlimailHttp.client(current).newBuilder().addInterceptor(user).build()

    /** Two requests at a time, whatever happens. */
    @Provides
    @Singleton
    @Background
    fun backgroundHttp(current: CurrentServer): OkHttpClient = PlimailHttp.client(current).newBuilder()
        .dispatcher(Dispatcher().apply { maxRequests = 2; maxRequestsPerHost = 2 })
        .build()

    @Provides
    @Singleton
    @Background
    fun backgroundMailApi(@Background client: OkHttpClient): MailApi = 
        PlimailHttp.retrofit(client.newBuilder().addInterceptor(AnswerLimitInterceptor(MAX_BACKGROUND_ANSWER)).build()).create(MailApi::class.java)

    @Provides
    @Singleton
    @Background
    fun backgroundAccountsApi(@Background client: OkHttpClient): AccountsApi = PlimailHttp.retrofit(client).create(AccountsApi::class.java)

    @Provides
    @Singleton
    @Background
    fun backgroundContactsApi(@Background client: OkHttpClient): ContactsApi = limited(client).create(ContactsApi::class.java)

    @Provides
    @Singleton
    @Background
    fun backgroundAddressBooksApi(@Background client: OkHttpClient): AddressBooksApi = limited(client).create(AddressBooksApi::class.java)

    private fun limited(client: OkHttpClient): Retrofit =
        PlimailHttp.retrofit(client.newBuilder().addInterceptor(AnswerLimitInterceptor(MAX_BACKGROUND_ANSWER)).build())

    @Provides
    @Singleton
    fun pictures(@ApplicationContext context: Context): PictureCache = PictureCache(File(context.cacheDir, PictureCache.FOLDER))

    @Provides
    @Singleton
    fun retrofit(client: OkHttpClient, pictures: PictureCache): Retrofit = PlimailHttp.retrofit(pictures.over(client))

    @Provides
    @Singleton
    fun accountsApi(retrofit: Retrofit): AccountsApi = retrofit.create(AccountsApi::class.java)

    @Provides
    @Singleton
    fun aiApi(retrofit: Retrofit): AiApi = retrofit.create(AiApi::class.java)

    @Provides
    @Singleton
    fun addressBooksApi(retrofit: Retrofit): AddressBooksApi = retrofit.create(AddressBooksApi::class.java)

    @Provides
    @Singleton
    fun authApi(retrofit: Retrofit): AuthApi = retrofit.create(AuthApi::class.java)

    @Provides
    fun createKeys(auth: AuthApi): CreateKeys = CreateKeys { auth.authMe().bodyOrThrow().user.createKeys == true }

    @Provides
    @Singleton
    fun calendarApi(client: OkHttpClient): CalendarApi =
        PlimailHttp.retrofit(client.newBuilder().addInterceptor(AnswerLimitInterceptor(MAX_CALENDAR_ANSWER)).build()).create(CalendarApi::class.java)

    @Provides
    @Singleton
    fun contactsApi(retrofit: Retrofit): ContactsApi = retrofit.create(ContactsApi::class.java)

    @Provides
    @Singleton
    fun mailApi(retrofit: Retrofit): MailApi = retrofit.create(MailApi::class.java)

    @Provides
    @Singleton
    fun mailSendApi(retrofit: Retrofit): MailSendApi = retrofit.create(MailSendApi::class.java)

    @Provides
    @Singleton
    fun labelsApi(retrofit: Retrofit): LabelsApi = retrofit.create(LabelsApi::class.java)

    @Provides
    @Singleton
    fun promotionsApi(retrofit: Retrofit): PromotionsApi = retrofit.create(PromotionsApi::class.java)

    @Provides
    @Singleton
    fun blockListApi(retrofit: Retrofit): BlockListApi = retrofit.create(BlockListApi::class.java)

    @Provides
    @Singleton
    fun notificationsApi(retrofit: Retrofit): NotificationsApi = retrofit.create(NotificationsApi::class.java)

    @Provides
    @Singleton
    fun searchApi(retrofit: Retrofit): SearchApi = retrofit.create(SearchApi::class.java)

    @Provides
    @Singleton
    fun senderFaviconsApi(retrofit: Retrofit): SenderFaviconsApi = retrofit.create(SenderFaviconsApi::class.java)

    @Provides
    @Singleton
    fun rulesApi(retrofit: Retrofit): RulesApi = retrofit.create(RulesApi::class.java)

    @Provides
    @Singleton
    fun autoreplyApi(retrofit: Retrofit): AutoreplyApi = retrofit.create(AutoreplyApi::class.java)

    @Provides
    @Singleton
    fun sieveApi(retrofit: Retrofit): SieveApi = retrofit.create(SieveApi::class.java)

    @Provides
    @Singleton
    fun signaturesApi(retrofit: Retrofit): SignaturesApi = retrofit.create(SignaturesApi::class.java)

    @Provides
    @Singleton
    fun syncApi(retrofit: Retrofit): SyncApi = retrofit.create(SyncApi::class.java)

    @Provides
    @Singleton
    fun systemApi(retrofit: Retrofit): SystemApi = retrofit.create(SystemApi::class.java)

    @Provides
    @Singleton
    fun tasksApi(retrofit: Retrofit): TasksApi = retrofit.create(TasksApi::class.java)

    @Provides
    @Singleton
    fun oauthApi(retrofit: Retrofit): OauthApi = retrofit.create(OauthApi::class.java)

    @Provides
    @Singleton
    fun pushApi(retrofit: Retrofit): PushApi = retrofit.create(PushApi::class.java)
}
