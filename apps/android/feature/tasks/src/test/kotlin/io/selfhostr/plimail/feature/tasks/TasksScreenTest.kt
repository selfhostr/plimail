package io.selfhostr.plimail.feature.tasks

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.selfhostr.plimail.core.designsystem.LocalTasksTab
import io.selfhostr.plimail.core.designsystem.MainTab
import io.selfhostr.plimail.core.designsystem.MainTabBar
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.LocalDate
import java.time.ZoneId

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class TasksScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val zone = ZoneId.of("UTC")
    private val work = TaskList("work", "Travail", "#3366cc", "Travail", readOnly = false)
    private val home = TaskList("home", "Maison", null, "Travail", readOnly = true)
    private fun task(id: String, list: String, title: String, due: TaskDue? = null, done: Boolean = false) =
        TaskEntry(id, list, "e", "u$id", title, null, due, done, null, null)

    private val state = TasksUiState(
        lists = listOf(work, home),
        tasks = listOf(
            task("1", "work", "Rapport", TaskDue("2027-03-09", true)),
            task("2", "home", "Pain", TaskDue("2027-03-10", true)),
        ),
        loaded = true,
        today = LocalDate.of(2027, 3, 10),
        zone = zone,
    )

    private fun show(state: TasksUiState, actions: TasksActions = object : TasksActions {}) {
        compose.setContent { PlimailTheme { AtFontScale { TasksScreen(state, actions) } } }
    }

    @Test
    fun `the Tâches tab is in the bottom bar only when tasks are on`() {
        var on by mutableStateOf(false)
        compose.setContent {
            PlimailTheme { CompositionLocalProvider(LocalTasksTab provides on) { MainTabBar(MainTab.Mail, {}) } }
        }
        assertEquals(0, compose.onAllNodesWithText("Tâches").fetchSemanticsNodes().size)
        on = true
        compose.waitForIdle()
        compose.onNodeWithText("Tâches").assertIsDisplayed()
    }

    @Test
    fun `tasks show with their due day, the list name and a late one apart`() {
        show(state)
        compose.onNodeWithText("Rapport").assertIsDisplayed()
        compose.onNodeWithText("Pain").assertIsDisplayed()
        compose.onNodeWithText("Aujourd'hui · Maison").assertIsDisplayed()
        compose.assertAccessible()
    }

    @Test
    fun `the tick of a read-only list is disabled and the others tick`() {
        val ticked = mutableListOf<String>()
        show(state, object : TasksActions {
            override fun toggle(task: TaskEntry) {
                ticked += task.id
            }
        })
        compose.onAllNodesWithContentDescriptionTick()[0].performClick()
        assertEquals(listOf("1"), ticked)
        compose.onAllNodesWithContentDescriptionTick()[1].assertIsNotEnabled()
    }

    @Test
    fun `an empty list, a failed list and a load error say so`() {
        show(state.copy(tasks = emptyList(), failedLists = listOf("Maison")))
        compose.onNodeWithText("Aucune tâche.").assertIsDisplayed()
        compose.onNodeWithText("Impossible de lire : Maison").assertIsDisplayed()
    }

    @Test
    fun `a load error offers a retry`() {
        var retried = false
        show(state.copy(tasks = emptyList(), error = TasksError.Load), object : TasksActions {
            override fun load() {
                retried = true
            }
        })
        compose.onNodeWithText("Impossible de charger les tâches.").assertIsDisplayed()
        compose.onNodeWithText("Réessayer").performClick()
        assertTrue(retried)
    }

    @Test
    fun `the editor of a read-only task cannot be saved or deleted`() {
        val editor = TaskEditor(state.tasks[1], "Pain", "", null, "home")
        show(state.copy(editor = editor))
        compose.onNodeWithText("Lecture seule").assertIsDisplayed()
        assertEquals(0, compose.onAllNodesWithText("Supprimer la tâche").fetchSemanticsNodes().size)
    }

    @Test
    fun `the editor of a task offers to delete it`() {
        var deleted: String? = null
        val editor = TaskEditor(state.tasks[0], "Rapport", "", null, "work")
        show(state.copy(editor = editor), object : TasksActions {
            override fun delete(task: TaskEntry) {
                deleted = task.id
            }
        })
        compose.onNodeWithText("Supprimer la tâche").performClick()
        assertEquals("1", deleted)
    }
}

private fun androidx.compose.ui.test.junit4.ComposeContentTestRule.onAllNodesWithContentDescriptionTick() =
    onAllNodesWithContentDescription("Terminer")
