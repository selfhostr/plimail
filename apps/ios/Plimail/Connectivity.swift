import Foundation
import Network
import Observation
import PlimailKit

/// Whether the phone has a network (`NWPathMonitor`). Offline, the mail shows what the phone kept (`MailCache`) and
/// the actions that change mail say they need a connection; back online, the app checks the session and reads again.
@MainActor @Observable
final class Connectivity {
    static let shared = Connectivity()

    /// Online until the monitor says otherwise: a first answer that is late must not show the app as offline.
    private(set) var isOnline = true
    /// Cellular or a hotspot, and Low Data Mode: what mail is downloaded ahead of its opening depends on them.
    private(set) var isMetered = false
    private(set) var isConstrained = false
    private let monitor = NWPathMonitor()
    @ObservationIgnored private var reconnected: [@MainActor () -> Void] = []

    private init() {
        // The UI test's `-offline YES`: no network, whatever the simulator has.
        if UserDefaults.standard.bool(forKey: "offline") {
            isOnline = false
            return
        }
        monitor.pathUpdateHandler = { @Sendable path in
            let online = path.status == .satisfied
            let (metered, constrained) = (path.isExpensive, path.isConstrained)
            Task { @MainActor in
                Connectivity.shared.isMetered = metered
                Connectivity.shared.isConstrained = constrained
                Connectivity.shared.update(online)
            }
        }
        monitor.start(queue: DispatchQueue(label: "Connectivity"))
    }

    /// Runs `action` each time the network comes back.
    func onReconnect(_ action: @escaping @MainActor () -> Void) {
        reconnected.append(action)
    }

    private func update(_ online: Bool) {
        guard online != isOnline else { return }
        isOnline = online
        if online { for action in reconnected { action() } }
    }

    /// A request that failed because there is no network, rather than because the server did not answer.
    static func isOffline(_ error: any Error) -> Bool {
        guard let error = PlimailClient.networkError(error) else { return false }
        let offline: [URLError.Code] = [.notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff]
        return !shared.isOnline || offline.contains(error.code)
    }
}
