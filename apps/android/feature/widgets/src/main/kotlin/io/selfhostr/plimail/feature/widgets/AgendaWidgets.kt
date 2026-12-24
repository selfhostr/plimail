package io.selfhostr.plimail.feature.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.glance.GlanceId
import androidx.glance.action.Action
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import io.selfhostr.plimail.api.endpoints.CalendarApi
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.WidgetPrivacy
import io.selfhostr.plimail.core.network.CurrentServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChangedBy
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import java.time.ZoneId
import java.util.concurrent.TimeUnit

// The home screen widgets: the agenda only, "Aujourd'hui" and "Semaine", as on iOS. They draw what
// AgendaWidgetWorker last read from the server into AgendaWidgetStore, and nothing else: no network and no
// credential in a widget. A tap opens the app on the Agenda ([EXTRA_OPEN_AGENDA]). With « Masquer le contenu des
// widgets » ([WidgetPrivacy]) they show « Contenu masqué » instead of the events.

/** The extra of the intent a widget opens the app with: the app shows the Agenda tab. */
const val EXTRA_OPEN_AGENDA = "io.selfhostr.plimail.extra.OPEN_AGENDA"

/** Which face a widget draws: its size picks the small or the medium one. */
enum class AgendaFace { Today, Week }

/** The date in a disc and the next events as cards. */
class TodayWidget : AgendaWidget(AgendaFace.Today)

/** The seven days to come as columns of bars, and the next events as cards. */
class WeekWidget : AgendaWidget(AgendaFace.Week)

abstract class AgendaWidget(private val face: AgendaFace) : GlanceAppWidget() {
    // The bitmaps of the cards and the bars are drawn at the widget's size.
    override val sizeMode: SizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val appWidgetId = GlanceAppWidgetManager(context).getAppWidgetId(id)
        val store = AgendaWidgetStore(context)
        val privacy = EntryPointAccessors.fromApplication(context, AgendaWidgetEntryPoint::class.java).widgetPrivacy()
        val open = openAgenda(context)
        // Read here, not in the composition: the first frame before the flows have emitted.
        val first = store.state(appWidgetId) to privacy.hidesContent.value
        provideContent {
            val states = remember { store.states(appWidgetId).combine(privacy.hidesContent) { s, h -> s to h } }
            val drawn by states.collectAsState(first)
            val (state, hidden) = drawn
            // Drawn again at each change of the store, the worker's runs included: the time moves on.
            val now = remember(drawn) { System.currentTimeMillis() }
            AgendaWidgetContent(face, state, now, ZoneId.systemDefault(), open, hidden)
        }
    }

    private fun openAgenda(context: Context): Action {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
        launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        launch.putExtra(EXTRA_OPEN_AGENDA, true)
        return actionStartActivity(launch)
    }
}

abstract class AgendaWidgetReceiver : GlanceAppWidgetReceiver() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        // The periodic read first: WorkManager then keeps its components on, and the one-off read cannot make
        // the system send this broadcast again (a known loop of widgets with WorkManager).
        AgendaWidgets.schedule(context)
        if (AgendaWidgetStore(context).snapshot() == null) AgendaWidgets.refresh(context)
        super.onUpdate(context, appWidgetManager, appWidgetIds)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        val store = AgendaWidgetStore(context)
        appWidgetIds.forEach(store::removeFilter)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        AgendaWidgets.cancelWhenNone(context)
    }
}

class TodayWidgetReceiver : AgendaWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TodayWidget()
}

class WeekWidgetReceiver : AgendaWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = WeekWidget()
}

@EntryPoint
@InstallIn(SingletonComponent::class)
interface AgendaWidgetEntryPoint {
    fun calendarApi(): CalendarApi
    fun sessions(): SessionRepository
    fun currentServer(): CurrentServer
    fun widgetPrivacy(): WidgetPrivacy
}

/** When the widgets read the server: every 30 minutes while one is on the home screen, and when the app asks. */
object AgendaWidgets {
    private const val PERIODIC = "agenda-widgets"
    private const val NOW = "agenda-widgets-now"

    /** Every 30 minutes (WorkManager's floor is 15): the events of the day, and a new day's date at most this late. */
    private const val PERIOD_MINUTES = 30L

    fun hasWidgets(context: Context): Boolean {
        val manager = AppWidgetManager.getInstance(context) ?: return false
        return listOf(TodayWidgetReceiver::class.java, WeekWidgetReceiver::class.java).any {
            manager.getAppWidgetIds(ComponentName(context, it)).isNotEmpty()
        }
    }

    fun schedule(context: Context) {
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            PERIODIC,
            ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<AgendaWidgetWorker>(PERIOD_MINUTES, TimeUnit.MINUTES).build(),
        )
    }

    /** A read now, when a widget is on the home screen: the app opened, a sign-in, a widget configured. */
    fun refresh(context: Context) {
        if (!hasWidgets(context)) return
        schedule(context)
        WorkManager.getInstance(context).enqueueUniqueWork(
            NOW,
            ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<AgendaWidgetWorker>().build(),
        )
    }

    /** The last widget left the home screen: no more reads. */
    fun cancelWhenNone(context: Context) {
        if (hasWidgets(context)) return
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        WorkManager.getInstance(context).cancelUniqueWork(NOW)
    }

    suspend fun drawAll(context: Context) {
        TodayWidget().updateAll(context)
        WeekWidget().updateAll(context)
    }

    /**
     * Follows the session for the whole app: signed out, nothing of the account stays on the home screen; signed
     * in, the widgets read the server. And « Masquer le contenu des widgets »: hidden at once from the snapshot
     * already there, shown again after a fresh read (as iOS's `hidesContentChanged`). Called once by the application.
     */
    fun follow(context: Context, auth: StateFlow<AuthState>, scope: CoroutineScope) {
        val app = context.applicationContext
        val privacy = EntryPointAccessors.fromApplication(app, AgendaWidgetEntryPoint::class.java).widgetPrivacy()
        scope.launch {
            privacy.hidesContent.drop(1).collect { hides ->
                if (!hasWidgets(app)) return@collect
                drawAll(app)
                if (!hides) refresh(app)
            }
        }
        scope.launch {
            auth.distinctUntilChangedBy { it::class }.collect { state ->
                when (state) {
                    is AuthState.SignedOut -> {
                        AgendaWidgetStore(app).clear()
                        if (hasWidgets(app)) drawAll(app)
                    }
                    is AuthState.SignedIn -> refresh(app)
                    else -> Unit
                }
            }
        }
    }
}

/** Reads the agenda for the widgets, writes it into [AgendaWidgetStore] and draws them again. */
class AgendaWidgetWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val context = applicationContext
        val deps = EntryPointAccessors.fromApplication(context, AgendaWidgetEntryPoint::class.java)
        val store = AgendaWidgetStore(context)
        when (deps.sessions().state.value) {
            // The server refused the token: the app sorts it out when it is opened, the widget keeps what it has.
            is AuthState.SignedIn -> if (deps.currentServer().waitsForApp) store.tick() else {
                val read = AgendaSnapshotReader(deps.calendarApi())
                    .read(System.currentTimeMillis(), ZoneId.systemDefault(), store.snapshot())
                // A sign-out while the server answered: nothing of the account goes back into the store.
                if (deps.sessions().state.value is AuthState.SignedIn) store.save(read) else store.clear()
            }
            is AuthState.SignedOut -> store.clear()
            // The session is there but unreadable for now: the same snapshot, at the new time.
            else -> store.tick()
        }
        AgendaWidgets.drawAll(context)
        return Result.success()
    }
}
