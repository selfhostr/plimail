package io.selfhostr.plimail

import android.content.Intent
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.platform.app.InstrumentationRegistry

/**
 * [MainActivity] started for a test. It puts `OwnEntry.kept` in the place of an intent from outside, and
 * ActivityScenario only follows an activity whose intent still matches the one it started: the test starts it with
 * that very intent (no launcher category), else the activity is never seen past `PRE_ON_CREATE`.
 */
fun mainActivityRule(): AndroidComposeTestRule<ActivityScenarioRule<MainActivity>, MainActivity> {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val intent = Intent(Intent.ACTION_MAIN).setClass(context, MainActivity::class.java)
    return AndroidComposeTestRule(ActivityScenarioRule<MainActivity>(intent)) { rule ->
        lateinit var activity: MainActivity
        rule.scenario.onActivity { activity = it }
        activity
    }
}
