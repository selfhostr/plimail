package io.selfhostr.plimail.core.network

import javax.inject.Inject
import javax.inject.Singleton

/**
 * The app is on the screen, or runs in the background (a worker, a push, a widget). Only on the screen does it renew
 * its device token, or end a session the server refuses (specs/mobile-offline.md): a phone left in a drawer loses its
 * access when its token ends, however much it downloads, and says so when it is opened. Set by the application.
 */
@Singleton
class AppOnScreen(@Volatile var now: Boolean) {
    @Inject
    constructor() : this(false)
}
