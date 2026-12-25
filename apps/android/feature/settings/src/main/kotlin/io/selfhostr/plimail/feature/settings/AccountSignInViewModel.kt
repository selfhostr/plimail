package io.selfhostr.plimail.feature.settings

import androidx.annotation.StringRes
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.api.endpoints.AccountsApi
import io.selfhostr.plimail.api.endpoints.OauthApi
import io.selfhostr.plimail.api.models.AccountWithAliases
import io.selfhostr.plimail.api.models.AutodiscoverBody
import io.selfhostr.plimail.api.models.AutodiscoverResult
import io.selfhostr.plimail.api.models.AutodiscoverSignIn
import io.selfhostr.plimail.api.models.CreateAccountBody
import io.selfhostr.plimail.api.models.DeviceSignInBody
import io.selfhostr.plimail.api.models.DeviceSignInErrorCode
import io.selfhostr.plimail.api.models.DeviceSignInStatus
import io.selfhostr.plimail.api.models.PortInput
import io.selfhostr.plimail.api.models.ReconnectReport
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.auth.Uptime
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.core.ui.SecretClipboard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException
import java.util.Locale
import javax.inject.Inject

/** Why the address did not lead further. */
enum class AddressError(@StringRes val message: Int) {
    Invalid(R.string.settings_signin_address_invalid),
    TooMany(R.string.settings_signin_address_too_many),
    Network(R.string.settings_error_network),
    SessionEnded(R.string.settings_error_session_ended),
    Locked(R.string.settings_error_locked),
}

/** The button under a failure: again with a new code, or nothing left to do here. */
enum class FailureAction(@StringRes val label: Int) {
    NewCode(R.string.settings_signin_new_code),
    Restart(R.string.settings_signin_restart),
    Close(R.string.settings_signin_close),
}

/** Why a sign-in with a code ended: a sentence and a button each. */
enum class SignInFailure(@StringRes val message: Int, val action: FailureAction = FailureAction.Restart) {
    Expired(R.string.settings_signin_failed_expired, FailureAction.NewCode),
    Denied(R.string.settings_signin_failed_denied),
    Locked(R.string.settings_signin_failed_locked),
    WrongAccount(R.string.settings_signin_failed_wrong_account),
    Exists(R.string.settings_signin_failed_exists, FailureAction.Close),
    AccountNotFound(R.string.settings_signin_failed_account_not_found, FailureAction.Close),
    NotConfigured(R.string.settings_signin_failed_not_configured, FailureAction.Close),
    Limit(R.string.settings_signin_failed_limit),
    SessionEnded(R.string.settings_error_session_ended, FailureAction.Close),
    Provider(R.string.settings_signin_failed_provider),
    Exchange(R.string.settings_signin_failed_exchange),
    Identity(R.string.settings_signin_failed_identity),
    NoRefreshToken(R.string.settings_signin_failed_no_refresh_token),
    Scope(R.string.settings_signin_failed_scope),

    /** The page to type the code on is not Microsoft's: it is not opened. */
    Page(R.string.settings_signin_failed_page),
    Network(R.string.settings_error_network),
    Failed(R.string.settings_signin_failed_other),
}

internal fun DeviceSignInErrorCode.toFailure(): SignInFailure = when (this) {
    DeviceSignInErrorCode.LOCKED -> SignInFailure.Locked
    DeviceSignInErrorCode.EXPIRED -> SignInFailure.Expired
    DeviceSignInErrorCode.DENIED -> SignInFailure.Denied
    DeviceSignInErrorCode.PROVIDER -> SignInFailure.Provider
    DeviceSignInErrorCode.EXCHANGE -> SignInFailure.Exchange
    DeviceSignInErrorCode.IDENTITY -> SignInFailure.Identity
    DeviceSignInErrorCode.NO_REFRESH_TOKEN -> SignInFailure.NoRefreshToken
    DeviceSignInErrorCode.SCOPE -> SignInFailure.Scope
    DeviceSignInErrorCode.ACCOUNT_NOT_FOUND -> SignInFailure.AccountNotFound
    DeviceSignInErrorCode.WRONG_ACCOUNT -> SignInFailure.WrongAccount
    DeviceSignInErrorCode.EXISTS -> SignInFailure.Exists
    DeviceSignInErrorCode.LIMIT -> SignInFailure.Limit
    DeviceSignInErrorCode.FAILED -> SignInFailure.Failed
}

/** What the screen shows. The steps that hold a code or a password do not print it ([toString]). */
sealed interface SignInStep {
    /** The first screen of a new account: who hosts the mailbox. [busy]: Google's way is being asked of the server. */
    data class Choice(val busy: Boolean = false) : SignInStep

    data class Address(val busy: Boolean = false, val error: AddressError? = null) : SignInStep

    /** A repair reads the account first. */
    data class Loading(val error: SettingsError? = null) : SignInStep

    /** [google]: an app password, with the two steps to get one; the address of a new account is typed there too. */
    data class Password(
        val form: AccountForm,
        val google: Boolean = false,
        val showServers: Boolean = false,
        val busy: Boolean = false,
        val error: SettingsError? = null,
    ) : SignInStep {
        override fun toString() = "Password(google=$google, busy=$busy, error=$error)"
    }

    data object Preparing : SignInStep

    /** [userCode] and [page] null: the process died meanwhile, the code was not kept; the sign-in goes on. */
    data class Code(val userCode: String?, val page: String?, val lost: Boolean = false) : SignInStep {
        override fun toString() = "Code(lost=$lost)"
    }

    /** Microsoft said yes: the mailbox is being opened. */
    data object Connecting : SignInStep

    /** The account is there, but Outlook.com does not let other apps in yet. [error]: why trying again did not tell. */
    data class ImapOff(val accountId: String, val error: SettingsError? = null) : SignInStep

    /** The account is there, but whether its mailbox opens is not known, or it did not: never said to be connected. */
    data class NotOpened(val accountId: String, val error: SettingsError) : SignInStep

    /** Microsoft, with no app of this server for this kind of account. */
    data class Unavailable(val work: Boolean) : SignInStep

    /**
     * The provider's own page, or a way in this app does not know: the web has it. [provider]: chosen before any
     * address was typed.
     */
    data class OnWeb(val url: String?, val provider: Provider? = null) : SignInStep

    data class Failed(val why: SignInFailure, val signedInAs: String? = null, val expected: String? = null) : SignInStep

    data class Done(val email: String, val repaired: Boolean) : SignInStep
}

/** Who hosts the mailbox, in the order of the first screen. */
enum class Provider { Google, Microsoft, Other }

data class AccountSignInUiState(
    val email: String = "",
    /** An account signed in again, not a new one. */
    val repair: Boolean = false,
    val step: SignInStep = SignInStep.Choice(),
    /** The address was typed under « Autre », and led to the step: it is the one to sign in with. */
    val byAddress: Boolean = false,
    /** Whether this server has its own app for Microsoft's work accounts; null until it is known. */
    val microsoft365: Boolean? = null,
) {
    /** A new Microsoft account with no address typed: it may be a work account, which does not take the code. */
    val asksWork: Boolean
        get() = !repair && !byAddress && (step is SignInStep.Code || step is SignInStep.Failed && step.why != SignInFailure.SessionEnded)

    /**
     * Where Back leads, null to leave the screen: a repair has one way only, and once the account is in Plimail, or on
     * its way there, the list of accounts has it.
     */
    val backTo: SignInStep?
        get() = when {
            repair -> null
            step is SignInStep.Address -> SignInStep.Choice()
            step is SignInStep.Password && step.busy -> null
            step is SignInStep.Failed && step.why == SignInFailure.SessionEnded -> null
            step is SignInStep.Password || step is SignInStep.Preparing || step is SignInStep.Code || step is SignInStep.Unavailable ||
                step is SignInStep.OnWeb || step is SignInStep.Failed -> if (byAddress) SignInStep.Address() else SignInStep.Choice()
            else -> null
        }
}

/** Google shows an app password in four groups of four letters: the spaces are only there to read it. */
internal fun typedPassword(password: String, google: Boolean): String =
    if (google && APP_PASSWORD.matches(password)) password.filterNot(Char::isWhitespace) else password

private val APP_PASSWORD = Regex("""\s*(?:[A-Za-z]{4}\s+){3}[A-Za-z]{4}\s*""")

/**
 * An address as it is sent: without the spaces, line ends and invisible characters a keyboard or a paste brings, and in
 * small letters, so that the same mailbox typed with a capital is not another account or another login.
 */
internal fun cleanAddress(typed: String): String =
    typed.filterNot { it.isWhitespace() || it.isISOControl() || it.category == CharCategory.FORMAT }.lowercase(Locale.ROOT)

internal const val IMAP_OFF_CODE = "ms_imap_disabled_personal"
private const val GOOGLE_IMAP = "imap.gmail.com"

/** Gmail's servers, and those of a company's domain at Google. */
internal fun googleForm(email: String) =
    AccountForm(email = email, imapHost = GOOGLE_IMAP, smtpHost = "smtp.gmail.com", smtpPort = "587", smtpSecurity = "STARTTLS")

/** An address of another provider, typed under « Google » by mistake: its password is not for Google. */
internal fun notGoogles(email: String): Boolean = ELSEWHERE.containsMatchIn(email)

private val ELSEWHERE = Regex(
    """@(?:(?:outlook|hotmail|live|msn|yahoo)\.|(?:icloud|me|mac|protonmail|ymail)\.com$|protonmail\.ch$|proton\.me$|pm\.me$)""",
    RegexOption.IGNORE_CASE,
)

internal fun AutodiscoverResult.toForm(email: String) = AccountForm(
    name = domain,
    email = email,
    imapHost = imap.host,
    imapPort = imap.port.toString(),
    user = username,
    smtpHost = smtp?.host.orEmpty(),
    smtpPort = (smtp?.port ?: 465).toString(),
    smtpSecurity = smtp?.tls?.value ?: "SSL",
    // Only when it is another login, not the same one in capitals.
    smtpUser = smtpUsername?.takeUnless { it.equals(username, ignoreCase = true) }.orEmpty(),
)

/** The body of `accounts.create`. */
internal fun AccountForm.toCreateBody(): CreateAccountBody {
    val address = email.trim()
    val smtp = smtpHost.trim()
    return CreateAccountBody(
        name = name.trim().ifEmpty { address },
        emailAddress = address,
        imapHost = imapHost.trim(),
        imapPort = imapPortNumber()?.let { PortInput.IntValue(it) },
        imapSkipTlsVerify = skipTlsVerify,
        smtpHost = smtp.ifEmpty { null },
        smtpPort = if (smtp.isEmpty()) null else smtpPortNumber()?.let { PortInput.IntValue(it) },
        smtpTls = if (smtp.isEmpty()) null else smtpSecurity,
        authUser = user.trim().ifEmpty { address },
        authPass = password,
        smtpAuthUser = smtpUser.trim().ifEmpty { null },
    )
}

/**
 * Adds a mail account, or signs one in again ([AccountSignInDestination]). A new one starts with who hosts it, as on the
 * web: Google's form, a code to type at Microsoft at once, or the address of any other, then what the server says of it (`signIn` of `accounts.autodiscover`, specs/api/oauth.md, "One way in"): a code to type at Microsoft, a
 * password, the web, or nothing. The app follows that answer and guesses nothing; a Microsoft address never gets a
 * password field.
 *
 * Neither the code nor the password is logged or saved. What survives the process is the address, the name the server
 * gave the sign-in (it opens nothing by itself, only this session may ask about it) and when it ends, so that the
 * person who comes back from the browser is not asked for a second code.
 */
@HiltViewModel
class AccountSignInViewModel @Inject constructor(
    private val handle: SavedStateHandle,
    private val accounts: AccountsApi,
    private val reconnects: AccountReconnectApi,
    private val oauth: OauthApi,
    private val sessions: SessionRepository,
    private val appLock: AppLock,
    private val uptime: Uptime,
    private val changed: AccountsChanged,
    private val integrations: IntegrationsStatusApi,
    private val clipboard: SecretClipboard? = null,
) : ViewModel() {
    // The field of [AccountSignInDestination], read by name so the JVM tests need no navigation runtime.
    private val accountId: String? = handle["accountId"]

    /** The Plimail session this screen adds an account to, or repairs one of. */
    private val owner: String? = sessions.session?.owner

    init {
        // Kept by the system for another user of this phone: neither their address nor their sign-in is this one's.
        if (handle.get<String>(OWNER) != owner) listOf(EMAIL, FLOW, FLOW_END, LINKED, BY_ADDRESS).forEach { handle.remove<Any>(it) }
        handle[OWNER] = owner
    }

    private val _state = MutableStateFlow(
        AccountSignInUiState(
            email = handle[EMAIL] ?: "",
            repair = accountId != null,
            step = if (accountId == null) SignInStep.Choice() else SignInStep.Loading(),
            byAddress = handle[BY_ADDRESS] ?: false,
        ),
    )
    val state: StateFlow<AccountSignInUiState> = _state.asStateFlow()

    private var job: Job? = null
    private var asking365: Job? = null
    private var wait: DeviceSignInWait? = null
    private var inFront = true

    /** False once the screen is closed or the model is gone: a secret is shown to nobody then. True until told otherwise. */
    private var screenOpen = true
    private var gone = false

    /** The address whose `accounts.create` got no answer: the account may be there. */
    private var addLost: String? = null

    /** Something changed for the wait: back in front, or « Réessayer ». */
    private val wake = Channel<Unit>(Channel.CONFLATED)

    /** For the cancellation sent as the screen goes away, when [viewModelScope] is over. */
    private val farewell = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    init {
        val flow: String? = handle[FLOW]
        val linked: String? = handle[LINKED]
        when {
            flow != null -> {
                if (accountId == null && !_state.value.byAddress) ask365()
                resume(flow, handle[FLOW_END] ?: 0L)
            }
            linked != null -> show(SignInStep.ImapOff(linked))
            accountId != null -> load()
        }
        viewModelScope.launch {
            sessions.state.collect { auth ->
                val ended = auth is AuthState.SignedOut || auth is AuthState.SignedIn && auth.session.owner != owner
                if (ended) sessionEnded()
            }
        }
    }

    /**
     * The Plimail session changed under this screen, which may outlive it in a tab left aside: what is typed or under
     * way here is not for the next user's accounts. Nothing is sent, the token at hand is not the one it began with.
     */
    private fun sessionEnded() {
        job?.cancel()
        asking365?.cancel()
        forgetFlow()
        handle.remove<String>(LINKED)
        addLost = null
        setEmail("")
        show(SignInStep.Failed(SignInFailure.SessionEnded))
    }

    /** The code was copied and is of no use any more. */
    fun forgetCopiedCode() {
        clipboard?.forget()
    }

    /**
     * The window is hidden before a secret step is published (it is never drawn without the flag), and shown again only
     * after a step that is not secret has replaced it. In doubt the flag stays.
     */
    private fun show(step: SignInStep) {
        val secret = step is SignInStep.Code || step is SignInStep.Password
        if (secret) hideSecret(step)
        _state.update { it.copy(step = step) }
        if (!secret) hideSecret(step)
    }

    /**
     * Out of screenshots and of the recents, as the whole app is with a PIN: while a code or a password step is on a
     * screen that is open. Going to the background does not close the screen, so the flag stays; closing it, or a late
     * answer after the model is gone, never leaves it set.
     */
    private fun hideSecret(step: SignInStep = _state.value.step) {
        appLock.setSecret(this, !gone && screenOpen && (step is SignInStep.Code || step is SignInStep.Password))
    }

    /** The screen is on (again): the secret steps hide the window. */
    fun screenOpened() {
        screenOpen = true
        hideSecret()
    }

    /** The screen was closed for good (not a rotation): the window may be shown again. */
    fun screenClosed() {
        screenOpen = false
        hideSecret()
    }

    private fun setEmail(email: String) {
        handle[EMAIL] = email
        _state.update { it.copy(email = email) }
    }

    private fun run(block: suspend () -> Unit) {
        job?.cancel()
        job = viewModelScope.launch { block() }
    }

    // Who hosts the mailbox

    fun choose(provider: Provider) {
        val step = _state.value.step as? SignInStep.Choice ?: return
        if (step.busy) return
        setByAddress(false)
        when (provider) {
            Provider.Other -> show(SignInStep.Address())
            Provider.Microsoft -> {
                ask365()
                show(SignInStep.Preparing)
                run { signIn() }
            }
            Provider.Google -> {
                show(SignInStep.Choice(busy = true))
                run {
                    // Without an answer the app password always works.
                    val offered = attempt(SettingsError.Load) { integrations.status().bodyOrThrow() }.getOrNull()?.google?.signIn
                    show(if (offered == true) onWeb(Provider.Google) else SignInStep.Password(googleForm(_state.value.email), google = true))
                }
            }
        }
    }

    /** For the line about work accounts, under the code. */
    private fun ask365() {
        asking365?.cancel()
        asking365 = viewModelScope.launch {
            val status = attempt(SettingsError.Load) { integrations.status().bodyOrThrow() }.getOrNull()
            _state.update { it.copy(microsoft365 = status?.microsoft?.configured == true) }
        }
    }

    /** « Se connecter avec Microsoft 365 »: Microsoft's own page, which the web opens. The code is of no use then. */
    fun useMicrosoft365() {
        cancelFlow()
        job?.cancel()
        show(onWeb(Provider.Microsoft))
    }

    /**
     * One step back ([AccountSignInUiState.backTo]), with nothing left of the one it leaves but the address: a code
     * waited for is cancelled. False when there is none: the screen closes.
     */
    fun back(): Boolean {
        val to = _state.value.backTo ?: return false
        cancelFlow()
        job?.cancel()
        setByAddress(false)
        show(to)
        return true
    }

    private fun setByAddress(value: Boolean) {
        handle[BY_ADDRESS] = value
        _state.update { it.copy(byAddress = value) }
    }

    // The address

    fun editEmail(email: String) {
        val step = _state.value.step as? SignInStep.Address ?: return
        if (step.busy) return
        setEmail(email)
        show(SignInStep.Address())
    }

    fun next() {
        val step = _state.value.step as? SignInStep.Address ?: return
        if (step.busy) return
        val email = cleanAddress(_state.value.email)
        if (!email.contains("@")) return show(SignInStep.Address(error = AddressError.Invalid))
        lookUp(email)
    }

    private fun lookUp(email: String) {
        setEmail(email)
        setByAddress(true)
        show(SignInStep.Address(busy = true))
        run { discover(email, account = null) }
    }

    /** A repair: which account, then as for a new one. */
    fun load() {
        show(SignInStep.Loading())
        run {
            attempt(SettingsError.Load) { accounts.accountsList().bodyOrThrow().firstOrNull { it.id == accountId } }
                .onSuccess { found ->
                    if (found == null) return@onSuccess show(SignInStep.Loading(SettingsError.NotFound))
                    setEmail(found.emailAddress)
                    // Outlook.com refused IMAP, not the sign-in: no new code is needed.
                    if (found.syncErrorCode == IMAP_OFF_CODE) imapOff(found.id) else discover(found.emailAddress, found)
                }
                .onFailure { e -> show(SignInStep.Loading(e.settingsError)) }
        }
    }

    /** Of a Microsoft account its provider signed in: with a code, unless this server says another way for its address. */
    private fun AccountWithAliases.ofMicrosoft() = oauthProvider == AccountWithAliases.OauthProvider.MICROSOFT

    private suspend fun discover(email: String, account: AccountWithAliases?) {
        val found = try {
            accounts.accountsAutodiscover(AutodiscoverBody(email)).bodyOrThrow()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return notFound(e, email, account)
        }
        follow(found, email, account)
    }

    private suspend fun notFound(e: Exception, email: String, account: AccountWithAliases?) {
        val status = (e as? ApiException)?.status
        val error = when {
            e is IOException -> AddressError.Network
            status == 401 -> AddressError.SessionEnded
            status == 423 -> AddressError.Locked
            status == 429 -> AddressError.TooMany
            status == 400 && account == null -> AddressError.Invalid
            else -> null
        }
        when {
            error != null && account != null -> show(SignInStep.Loading(e.toSettingsError(SettingsError.Load)))
            error != null -> show(SignInStep.Address(error = error))
            // An answer of a newer server this app cannot read.
            status == null -> show(onWeb())
            // No known server for its domain: the account itself says it is Microsoft's.
            account != null && account.ofMicrosoft() -> signIn()
            // A repaired account already has its servers; for a new one they are typed.
            account != null -> show(passwordAgain(account, google = false))
            else -> show(SignInStep.Password(AccountForm(name = email, email = email, user = email), showServers = true))
        }
    }

    private suspend fun follow(found: AutodiscoverResult, email: String, account: AccountWithAliases?) {
        val google = found.oauth == AutodiscoverResult.Oauth.GOOGLE
        val microsoft = found.oauth == AutodiscoverResult.Oauth.MICROSOFT
        when (found.signIn) {
            AutodiscoverSignIn.CODE -> when {
                // It holds a password Microsoft no longer takes: only a new account can be signed in with a code.
                account != null && account.oauthProvider == null -> show(SignInStep.Failed(SignInFailure.Exists))
                else -> signIn()
            }
            AutodiscoverSignIn.UNAVAILABLE ->
                show(SignInStep.Unavailable(work = found.microsoftAccount != AutodiscoverResult.MicrosoftAccount.PERSONAL))
            AutodiscoverSignIn.REDIRECT -> show(onWeb())
            // Null: an older server, which knows of no other way than a password on this phone.
            AutodiscoverSignIn.PASSWORD, null -> when {
                account != null && account.ofMicrosoft() && found.signIn != null -> signIn()
                microsoft -> show(onWeb())
                account != null -> show(passwordAgain(account, google))
                google -> show(SignInStep.Password(googleForm(email), google = true))
                else -> show(SignInStep.Password(found.toForm(email)))
            }
        }
    }

    private fun passwordAgain(account: AccountWithAliases, google: Boolean): SignInStep =
        // Signed in at its provider: it has no password to type again.
        if (account.oauthProvider != null) onWeb()
        else SignInStep.Password(account.toForm(), google = google || account.imapHost.equals(GOOGLE_IMAP, ignoreCase = true))

    private fun onWeb(provider: Provider? = null) =
        SignInStep.OnWeb(sessions.session?.serverUrl?.let { "${it.trimEnd('/')}/settings/accounts" }, provider)

    // A password

    fun edit(change: (AccountForm) -> AccountForm) {
        val step = _state.value.step as? SignInStep.Password ?: return
        if (step.busy) return
        val form = change(step.form)
        // Google's form has the address in it: it is the one kept on the way back.
        if (form.email != step.form.email) setEmail(form.email)
        show(step.copy(form = form, error = null))
    }

    fun toggleServers() {
        val step = _state.value.step as? SignInStep.Password ?: return
        show(step.copy(showServers = !step.showServers))
    }

    /** `accounts.test` first: an account whose servers refuse it is not added. */
    fun submit() {
        val step = _state.value.step as? SignInStep.Password ?: return
        if (step.busy || !step.ready) return
        val email = if (accountId == null) cleanAddress(step.form.email) else step.form.email
        // It goes where it belongs, and the password typed for Google nowhere.
        if (accountId == null && step.google && notGoogles(email)) return lookUp(email)
        if (accountId == null) setEmail(email)
        val form = step.form.copy(email = email, password = typedPassword(step.form.password, step.google))
        show(step.copy(busy = true, error = null))
        run {
            val test = attempt(SettingsError.Test) { accounts.accountsTest(form.toTestBody(accountId)).bodyOrThrow().toResult() }
            val refused = test.getOrNull()?.takeIf { !it.ok }
            if (refused != null) {
                val error = refused.error ?: SettingsError.SignInRefused
                return@run show(step.copy(error = if (step.google && error == SettingsError.ProbeAuthFailed) SettingsError.GoogleRefused else error))
            }
            val failure = test.exceptionOrNull() ?: if (accountId == null) add(form) else {
                attempt(SettingsError.Save) { accounts.accountsUpdate(accountId, form.toUpdateBody()).bodyOrThrow() }.exceptionOrNull()
            }
            if (failure == null) show(SignInStep.Done(form.email, repaired = accountId != null))
            else show(step.copy(error = failure.settingsError))
        }
    }

    /**
     * Adds the account once: the server takes a second one with the same address, so what is there is read first. After
     * an answer that was lost, finding it there means it was added. Null when it is there, else why not.
     */
    private suspend fun add(form: AccountForm): Throwable? {
        val known = attempt(SettingsError.Save) { accounts.accountsList().bodyOrThrow() }
        val list = known.getOrNull() ?: return known.exceptionOrNull()
        if (list.any { it.emailAddress.trim().equals(form.email, ignoreCase = true) }) {
            return if (addLost == form.email) null else SettingsFailure(SettingsError.AlreadyThere)
        }
        // Until an answer says otherwise.
        addLost = form.email
        val added = attempt(SettingsError.Save) { accounts.accountsCreate(form.toCreateBody()).bodyOrThrow() }
        val failure = added.exceptionOrNull() ?: return null
        if ((failure as? SettingsFailure)?.lost != true) {
            // A refusal is an answer: nothing was added.
            addLost = null
            return failure
        }
        // No network: the next try looks first. Something answered, a 5xx: the server can be asked now.
        if (failure.settingsError == SettingsError.Network) return failure
        val now = attempt(SettingsError.Save) { accounts.accountsList().bodyOrThrow() }.getOrNull().orEmpty()
        if (now.any { it.emailAddress.trim().equals(form.email, ignoreCase = true) }) return null
        return SettingsFailure(SettingsError.AddUnknown)
    }

    // A code

    /** The screen shows, or no longer does: nothing is asked meanwhile. */
    fun front(on: Boolean) {
        inFront = on
        if (on) wait?.back() else wait?.left()
        wake.trySend(Unit)
    }

    /** « Réessayer » while the network is lost. */
    fun checkNow() {
        wait?.hurry()
        wake.trySend(Unit)
    }

    /** A new code; the sign-in before it is over. */
    fun restart() {
        cancelFlow()
        if (accountId != null) return load()
        show(SignInStep.Preparing)
        run { signIn() }
    }

    private suspend fun signIn() {
        show(SignInStep.Preparing)
        val asking = currentCoroutineContext()[Job]
        val code = try {
            // Not dropped half way: a sign-in nobody waits for any more is cancelled once its name is known.
            withContext(NonCancellable) {
                oauth.oauthDeviceStart(DeviceSignInBody(accountId = accountId)).bodyOrThrow().also {
                    if (asking?.isActive != false) handle[FLOW] = it.id else sendCancel(it.id)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val why = startFailure(e)
            // This server has no code to give: the address says what can be done. One that led here already did.
            val byAddress = accountId != null || _state.value.byAddress
            return show(if (why == SignInFailure.NotConfigured && !byAddress) SignInStep.Address() else SignInStep.Failed(why))
        }
        val page = microsoftPage(code.verificationUri)
        if (page == null) {
            cancelFlow()
            return show(SignInStep.Failed(SignInFailure.Page))
        }
        val w = DeviceSignInWait.started(uptime::millis, code.expiresIn.toLong(), code.interval.toLong())
        handle[FLOW_END] = w.expiresAt
        show(SignInStep.Code(code.userCode, page))
        watch(code.id, w)
    }

    private fun startFailure(e: Exception): SignInFailure = when {
        e is IOException -> SignInFailure.Network
        e !is ApiException -> SignInFailure.Failed
        e.status == 401 -> SignInFailure.SessionEnded
        e.status == 423 -> SignInFailure.Locked
        else -> when (e.payload?.code) {
            "not_configured" -> SignInFailure.NotConfigured
            "account_not_found" -> SignInFailure.AccountNotFound
            "limit" -> SignInFailure.Limit
            else -> when (e.status) {
                429 -> SignInFailure.Limit
                // An older server has no such route.
                404 -> SignInFailure.NotConfigured
                else -> SignInFailure.Provider
            }
        }
    }

    /** The process died while the person was at Microsoft. */
    private fun resume(flow: String, end: Long) {
        show(SignInStep.Code(userCode = null, page = null))
        run { watch(flow, DeviceSignInWait.resumed(uptime::millis, end)) }
    }

    private suspend fun watch(id: String, w: DeviceSignInWait) {
        wait = w
        if (!inFront) w.left()
        while (true) {
            val left = w.untilNext()
            when {
                left == null -> wake.receive()
                left > 0 -> withTimeoutOrNull(left) { wake.receive() }
                check(id, w) -> return
            }
        }
    }

    /** One question to the server; true when the sign-in is over. */
    private suspend fun check(id: String, w: DeviceSignInWait): Boolean {
        val answer = try {
            oauth.oauthDeviceCheck(id).bodyOrThrow()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            when {
                e is IOException || e is ApiException && (e.status >= 500 || e.status == 429 || e.status == 408) -> {
                    w.noAnswer()
                    return waiting(id, w)
                }
                // Not known any more: the server restarted, or another device took a new code.
                e is ApiException && e.status == 404 -> return ended(SignInStep.Failed(SignInFailure.Expired))
                e is ApiException && e.status == 401 -> return ended(SignInStep.Failed(SignInFailure.SessionEnded))
                e is ApiException && e.status == 423 -> {
                    sendCancel(id)
                    return ended(SignInStep.Failed(SignInFailure.Locked))
                }
                else -> {
                    sendCancel(id)
                    return ended(SignInStep.Failed(SignInFailure.Failed))
                }
            }
        }
        return when (answer) {
            is DeviceSignInStatus.PendingWrapper -> {
                w.pending(answer.value.retryAfter.toLong())
                waiting(id, w)
            }
            is DeviceSignInStatus.FailedWrapper ->
                answer.value.let { ended(SignInStep.Failed(it.error.toFailure(), it.signedInAs, it.expected)) }
            is DeviceSignInStatus.DoneWrapper -> {
                ended(SignInStep.Connecting)
                // The address that signed in, whatever was typed.
                setEmail(answer.value.email)
                connect(answer.value.accountId, again = !answer.value.created)
                true
            }
        }
    }

    private fun waiting(id: String, w: DeviceSignInWait): Boolean {
        if (w.over) {
            sendCancel(id)
            return ended(SignInStep.Failed(SignInFailure.Expired))
        }
        (_state.value.step as? SignInStep.Code)?.let { if (it.lost != w.lost) show(it.copy(lost = w.lost)) }
        return false
    }

    private fun ended(step: SignInStep): Boolean {
        forgetFlow()
        show(step)
        return true
    }

    /**
     * Opens the mailbox. Only the server's word makes it connected (`connecting` counts, it goes on by itself): no
     * answer, or a refusal to answer, says nothing of the mailbox. [wasOff]: IMAP was off before this try.
     * [again]: the account was in Plimail already.
     */
    private suspend fun connect(id: String, wasOff: Boolean = false, again: Boolean = false) {
        val answer = attempt(SettingsError.Test) { reconnects.reconnect(id).bodyOrThrow() }
        val failed = (answer.getOrNull() as? ReconnectReport.FailedWrapper)?.value
        val error = answer.exceptionOrNull()?.settingsError ?: SettingsError.SignInRefused.takeIf { failed != null }
        when {
            failed?.code == IMAP_OFF_CODE -> imapOff(id)
            error == null -> {
                handle.remove<String>(LINKED)
                show(SignInStep.Done(_state.value.email, repaired = accountId != null || again))
            }
            // The server did not say: what was known still holds.
            wasOff && failed == null -> show(SignInStep.ImapOff(id, error))
            else -> show(SignInStep.NotOpened(id, error))
        }
    }

    private fun imapOff(id: String) {
        handle[LINKED] = id
        show(SignInStep.ImapOff(id))
    }

    /** Once IMAP was allowed at Outlook.com, or the network is back: no new code is needed. */
    fun retryConnection() {
        val step = _state.value.step
        val id = (step as? SignInStep.ImapOff)?.accountId ?: (step as? SignInStep.NotOpened)?.accountId ?: return
        show(SignInStep.Connecting)
        run { connect(id, wasOff = step is SignInStep.ImapOff) }
    }

    private fun forgetFlow() {
        wait = null
        handle.remove<String>(FLOW)
        handle.remove<Long>(FLOW_END)
    }

    private fun cancelFlow() {
        handle.get<String>(FLOW)?.let(::sendCancel)
        forgetFlow()
    }

    /** `oauth.deviceCancel`: nothing is linked any more. Without an answer the code ends by itself, and nobody asks. */
    private fun sendCancel(id: String) {
        farewell.launch {
            try {
                oauth.oauthDeviceCancel(id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
            // A check under way may have linked the account just before, its answer lost: the list is read again.
            changed.tell()
        }
    }

    override fun onCleared() {
        // Left while the server was adding or opening the account: the list says what became of it.
        val step = _state.value.step
        if (addLost != null || step is SignInStep.Connecting || (step as? SignInStep.Password)?.busy == true) changed.tell()
        cancelFlow()
        forgetCopiedCode()
        gone = true
        appLock.setSecret(this, false)
    }

    private companion object {
        const val OWNER = "owner"
        const val EMAIL = "email"
        const val FLOW = "flow"
        const val FLOW_END = "flowEnd"
        const val LINKED = "linked"
        const val BY_ADDRESS = "byAddress"
    }
}

/** Which sign-in to Plimail: the device's name on its server, the same when its token is renewed. */
private val StoredSession.owner: String get() = "$deviceId@$serverUrl"

/** Enough is filled to try the servers. */
internal val SignInStep.Password.ready: Boolean get() = form.valid() && form.password.isNotEmpty()
