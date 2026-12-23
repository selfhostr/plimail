import os

/// The app's journal (Console, sysdiagnose). Only what failed, never an address, a name or a file.
enum Log {
    static let network = Logger(subsystem: "ch.kxn.plimail", category: "network")
}
