import Foundation
import PlimailKit
import SwiftUI

// A stand-in for the media connection, for the UI tests (`-callFakeMedia`): the simulator has no microphone and the tests have
// no media server. Camille speaks by turns, Marc is muted and shares his screen. `-callFakeEvent removed|deleted|reconnect`
// makes something happen three seconds after the connection. Nothing of it runs without the argument.

final class UITestCallMedia: CallMedia, @unchecked Sendable {
    // The mock server's people (MockServer/server.mjs).
    private static let me = "0d4e6f8a-1b2c-4d3e-8f5a-6b7c8d9e0f12"
    private static let camille = "a1000000-0000-4000-8000-000000000002"
    private static let marc = "a1000000-0000-4000-8000-000000000003"

    private let lock = NSLock()
    private var continuation: AsyncStream<CallMediaEvent>.Continuation?
    private var microphone = false
    private var camera = false
    private var screen = false
    let tracks = CallScreenTracks()
    private var camilleSpeaking = false
    private var ticker: Task<Void, Never>?

    func events() -> AsyncStream<CallMediaEvent> {
        AsyncStream { continuation in lock.withLock { self.continuation = continuation } }
    }

    private func emit(_ event: CallMediaEvent) { _ = lock.withLock { continuation }?.yield(event) }

    private func peers() -> [CallPeer] {
        let (mic, speaking, cam, sharing) = lock.withLock { (microphone, camilleSpeaking, camera, screen) }
        var list = [
            CallPeer(identity: Self.me, name: "Alex Martin", isLocal: true, isMuted: !mic, isSharingScreen: sharing, hasCamera: cam),
            CallPeer(identity: Self.camille, name: "Camille Roy", isSpeaking: speaking),
            CallPeer(identity: Self.marc, name: "marc", isMuted: true, isSharingScreen: true),
        ]
        // The mock's bot (`bots=on` puts it in "Café" with its status): the same identity as the room's participant.
        if ProcessInfo.processInfo.arguments.contains("-callFakeBot") {
            list.append(CallPeer(identity: "bot:e1000000-0000-4000-8000-000000000001", name: "djsnake"))
        }
        return list
    }

    func connect(url: String, token: String) async throws {
        emit(.peers(peers()))
        let event = Self.argument("-callFakeEvent")
        ticker = Task { [weak self] in
            var turns = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(700))
                guard let self else { return }
                turns += 1
                self.lock.withLock { self.camilleSpeaking.toggle() }
                self.emit(.peers(self.peers()))
                if turns == 4 {
                    switch event {
                    case "removed": self.emit(.disconnected(.removed))
                    case "deleted": self.emit(.disconnected(.roomDeleted))
                    case "reconnect": self.emit(.reconnecting)
                    default: break
                    }
                }
                if turns == 8, event == "reconnect" { self.emit(.reconnected) }
            }
        }
    }

    func setMicrophone(enabled: Bool) async throws {
        lock.withLock { microphone = enabled }
        emit(.peers(peers()))
    }

    func setNoiseReduction(enabled: Bool) async throws {}
    func setCamera(enabled: Bool, facing: CameraFacing) async throws {
        lock.withLock { camera = enabled }
        emit(.peers(peers()))
        await MainActor.run { tracks.changed() }
    }
    var canShareScreen: Bool { true }
    /// The real media shows iOS's sheet and the sharing starts when the user starts it there: here it starts at once.
    func setScreenShare(enabled: Bool) async throws {
        lock.withLock { screen = enabled }
        emit(.peers(peers()))
    }
    func switchCamera(to facing: CameraFacing) async throws {}
    func setVolume(_ volume: Double, identity: String) {}
    func setDeafened(_ deafened: Bool) {}
    func setWatching(identity: String, _ watching: Bool) {}

    func disconnect() async {
        ticker?.cancel()
        ticker = nil
        emit(.disconnected(.requested))
        _ = lock.withLock { continuation }?.finish()
    }

    private static func argument(_ name: String) -> String? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: name), index + 1 < arguments.count else { return nil }
        return arguments[index + 1]
    }
}

extension UITestCallMedia: CallCameraProviding {
    func setVisibleCameras(_ identities: Set<String>) {}

    @MainActor
    func cameraView(identity: String, isLocal: Bool, mirrored: Bool, fit: Bool) -> AnyView? {
        guard isLocal, lock.withLock({ camera }) else { return nil }
        _ = fit
        return AnyView(
            LinearGradient(colors: [.orange, .pink], startPoint: .top, endPoint: .bottom)
                .accessibilityIdentifier("callFakeCamera"))
    }
}

extension UITestCallMedia: CallScreenProviding {
    @MainActor
    func screenView(identity: String) -> AnyView {
        AnyView(
            ZStack {
                LinearGradient(colors: [.indigo, .teal], startPoint: .topLeading, endPoint: .bottomTrailing)
                Text("Écran partagé").font(.title).foregroundStyle(.white)
            }
            .accessibilityIdentifier("callFakeScreen"))
    }
}
