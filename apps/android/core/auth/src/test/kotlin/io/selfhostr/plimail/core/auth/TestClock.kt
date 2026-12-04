package io.selfhostr.plimail.core.auth

import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/** A clock the test moves by hand. */
class TestClock(var now: Long = Instant.parse("2026-12-04T08:00:00Z").toEpochMilli()) : Clock() {
    override fun getZone(): ZoneId = ZoneOffset.UTC
    override fun withZone(zone: ZoneId?): Clock = this
    override fun instant(): Instant = Instant.ofEpochMilli(now)
    override fun millis(): Long = now

    fun advanceMinutes(m: Long) {
        now += m * 60_000
    }
}
