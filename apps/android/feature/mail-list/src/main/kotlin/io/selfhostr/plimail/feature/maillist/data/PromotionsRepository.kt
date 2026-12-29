package io.selfhostr.plimail.feature.maillist.data

import android.util.Log
import io.selfhostr.plimail.api.endpoints.PromotionsApi
import io.selfhostr.plimail.api.models.PromotionCorrection
import io.selfhostr.plimail.api.models.PromotionsAccountState
import io.selfhostr.plimail.api.models.PromotionsMode
import io.selfhostr.plimail.api.models.PromotionsModeBody
import io.selfhostr.plimail.api.models.UndoNotPromotionBody
import io.selfhostr.plimail.core.database.MailCache
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/** The setting of one account for the Promotions folder. */
@Serializable
data class PromoAccount(
    val accountId: String,
    /** `off`, `trial` (set on the computer, nothing moves) or `on`. */
    val mode: String,
    val available: Boolean,
    /** Why it is not offered: `gmail`, `jmap` or `read_only`. */
    val reason: String? = null,
    val folder: String? = null,
    val folderMissing: Boolean = false,
    /** What `put back` would put back. */
    val filed: Int = 0,
    /** The mails of the folder. */
    val total: Int = 0,
) {
    val on: Boolean get() = mode == "on"

    /** Plimail's sorting is off and the folder holds mail it did not file: the mail provider sorts into it. */
    val sortedByProvider: Boolean get() = available && mode == "off" && filed == 0 && folder != null && total > 0
}

@Serializable
data class Promotions(val accounts: List<PromoAccount>) {
    fun account(id: String): PromoAccount? = accounts.firstOrNull { it.accountId == id }

    /** True for a mail that sits in the Promotions folder of its account. */
    fun filedHere(accountId: String, folder: String): Boolean =
        account(accountId)?.let { it.available && it.folder == folder } == true
}

/** Why a change of the setting was not made. */
enum class PromoFailure { NoMove, Gmail, ReadOnly, Unreachable, Other }

/**
 * « Ce n'est pas une promotion » as answered: [id] is null when the mail came back under an unknown id; [stays] when the
 * sender's next mails stay in the inbox (Plimail sorts).
 */
data class Corrected(val id: String?, val moved: Boolean, val stays: Boolean = true)

/** A long filing or putting back under way, for one account. */
data class PromoWork(val accountId: String, val filing: Boolean, val failed: Boolean = false, val done: Boolean = false)

/**
 * The Promotions folder (`/api/promotions`). [state] is null until a server that has these routes answered: an older one
 * (404) shows nothing. The last answer is kept on the phone, for the entry without a network.
 */
@Singleton
class PromotionsRepository @Inject constructor(
    private val api: PromotionsApi,
    private val cache: MailCache,
) {
    private val _state = MutableStateFlow<Promotions?>(null)
    val state: StateFlow<Promotions?> = _state.asStateFlow()

    private val _work = MutableStateFlow<PromoWork?>(null)

    /** The filing runs on whatever screen is shown: hundreds of mails take a while. */
    val work: StateFlow<PromoWork?> = _work.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @Volatile
    private var session = 0

    /** Reads the setting; false when the server did not answer (what was known stays). */
    suspend fun refresh(): Boolean {
        val asked = session
        val gen = cache.generation
        if (_state.value == null) {
            kept()?.let { if (asked == session) _state.value = it }
        }
        return try {
            val res = api.promotionsState().bodyOrThrow()
            val next = Promotions(res.accounts.map { it.toModel() })
            if (asked == session) {
                _state.value = next
                cache.guarded(gen) { cache.putValue(KEY, null, PlimailHttp.json.encodeToString(Promotions.serializer(), next)) }
            }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            if (e.status == 404 && asked == session) {
                _state.value = null
                cache.guarded(gen) { cache.putValue(KEY, null, "") }
            }
            e.status == 404
        } catch (e: Exception) {
            Log.w(TAG, "promotions not read", e)
            false
        }
    }

    private suspend fun kept(): Promotions? = try {
        cache.value(KEY)?.takeIf { it.isNotEmpty() }?.let { PlimailHttp.json.decodeFromString(Promotions.serializer(), it) }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /** Null when done; the account's line is then the server's. */
    suspend fun setMode(accountId: String, on: Boolean): PromoFailure? = try {
        val wanted = if (on) "on" else "off"
        val mode = PromotionsMode.entries.first { it.value == wanted }
        val account = api.promotionsSetMode(accountId, PromotionsModeBody(mode)).bodyOrThrow().account.toModel()
        _state.value = _state.value?.let { s -> s.copy(accounts = s.accounts.map { if (it.accountId == accountId) account else it }) }
        refresh()
        null
    } catch (e: CancellationException) {
        throw e
    } catch (e: ApiException) {
        when {
            e.payload?.code == "no_move" -> PromoFailure.NoMove
            e.payload?.code == "gmail" -> PromoFailure.Gmail
            e.payload?.code == "read_only" -> PromoFailure.ReadOnly
            e.status == 502 -> PromoFailure.Unreachable
            else -> PromoFailure.Other
        }
    } catch (_: IOException) {
        PromoFailure.Unreachable
    } catch (_: Exception) {
        PromoFailure.Other
    }

    /** How many mails of the last 30 days would be filed; 0 when the server did not say. */
    suspend fun recentCount(accountId: String): Int = try {
        api.promotionsRecent(accountId).bodyOrThrow().count.toInt()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        0
    }

    fun fileRecent(accountId: String) = run(accountId, filing = true) {
        do {
            val r = api.promotionsFileRecent(accountId).bodyOrThrow()
            val left = r.remaining.toInt()
            val did = r.moved.toInt() + r.kept.toInt()
            if (left > 0 && did == 0) return@run false
        } while (left > 0)
        true
    }

    fun putBack(accountId: String) = run(accountId, filing = false) {
        do {
            val r = api.promotionsPutBack(accountId).bodyOrThrow()
            val left = r.remaining.toInt()
            if (left > 0 && r.moved.toInt() == 0) return@run false
            if (left == 0 && r.failed.toInt() > 0) return@run false
        } while (left > 0)
        true
    }

    private fun run(accountId: String, filing: Boolean, block: suspend () -> Boolean) {
        val asked = session
        _work.value = PromoWork(accountId, filing)
        scope.launch {
            val ok = try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "promotions not moved", e)
                false
            }
            if (asked != session) return@launch
            refresh()
            _work.value = PromoWork(accountId, filing, failed = !ok, done = true)
        }
    }

    /** « Ce n'est pas une promotion »; null when nothing changed. */
    suspend fun notPromotion(messageId: String): Corrected? = correction { api.promotionsNotPromotion(messageId).bodyOrThrow() }

    /** « Annuler »; [refile] is the `moved` of the answer above. */
    suspend fun undoNotPromotion(messageId: String, refile: Boolean): Corrected? =
        correction { api.promotionsUndoNotPromotion(messageId, UndoNotPromotionBody(refile)).bodyOrThrow() }

    private suspend fun correction(send: suspend () -> PromotionCorrection): Corrected? = try {
        val res = send()
        Corrected(res.id, res.moved, stays = res.sender != null)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "promotion not corrected", e)
        null
    }

    /** Sign-out: nothing of the one who left stays in memory (the kept value goes with the cache). */
    fun clear() {
        session++
        scope.coroutineContext.cancelChildren()
        _state.value = null
        _work.value = null
    }

    private fun PromotionsAccountState.toModel() = PromoAccount(
        accountId, mode.value, available, reason?.value, folder, folderMissing, filed.toInt(), total.toInt(),
    )

    private companion object {
        const val KEY = "promotions"
        const val TAG = "PromotionsRepository"
    }
}
