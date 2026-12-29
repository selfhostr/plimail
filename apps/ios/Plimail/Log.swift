import Foundation
import os

/// The app's journal (Console, sysdiagnose). Only what failed, never an address, a name or a file.
enum Log {
    static let network = Logger(subsystem: Bundle.main.bundleIdentifier ?? "plimail", category: "network")
    static let contacts = Logger(subsystem: Bundle.main.bundleIdentifier ?? "plimail", category: "contacts")
}
