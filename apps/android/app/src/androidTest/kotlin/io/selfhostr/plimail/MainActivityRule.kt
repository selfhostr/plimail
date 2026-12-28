package io.selfhostr.plimail

import android.app.LocaleManager
import android.content.Intent
import android.os.Build
import android.os.LocaleList
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.platform.app.InstrumentationRegistry

/**
 * [MainActivity] started for a test. It puts `OwnEntry.kept` in the place of an intent from outside, and
 * ActivityScenario only follows an activity whose intent still matches the one it started: the test starts it with
 * that very intent (no launcher category), else the activity is never seen past `PRE_ON_CREATE`.
 *
 * The app is in French, the language these tests read, whatever the language of the emulator.
 */
fun mainActivityRule(): AndroidComposeTestRule<ActivityScenarioRule<MainActivity>, MainActivity> {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fr-FR")
    }
    val intent = Intent(Intent.ACTION_MAIN).setClass(context, MainActivity::class.java)
    return AndroidComposeTestRule(ActivityScenarioRule<MainActivity>(intent)) { rule ->
        lateinit var activity: MainActivity
        rule.scenario.onActivity { activity = it }
        activity
    }
}
