import PlimailKit
import SwiftUI
import UIKit

// The call: its full screen (who is there, the controls), the compact bar that follows the user over the other screens, and
// the viewer of a shared screen. State and actions are in CallCenter; the words are those of the web client.

/// The ring around someone who speaks: the web's online green.
@MainActor private let speakingGreen = PresenceDot.color(.online) ?? Color.info

// MARK: The call screen

struct CallScreen: View {
    @Bindable private var call = CallCenter.shared
    @Environment(MailStore.self) private var store
    @State private var removing: CallPeer?
    @State private var volumeFor: String?
    @State private var showsAudioSettings = false
    @State private var knownPeople: [String: String] = [:]

    private var state: RoomCallState { call.state }

    var body: some View {
        VStack(spacing: 0) {
            header
            banners
            if let reason = state.endReason {
                ended(reason)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if !sharers.isEmpty { sharesSection }
                        peopleSection
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 12)
                }
                controls
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("callScreen")
        .themedConfirmation(
            removing.map { String(localized: "Retirer \($0.name) du salon ?") },
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            message: String(localized: "La personne peut revenir : pour l'en empêcher, changez l'accès du salon.")
        ) {
            guard let person = removing else { return [] }
            return [
                MenuAction(
                    title: String(localized: "Retirer du salon"), symbol: "person.fill.xmark", role: .destructive,
                    identifier: "callRemoveConfirm"
                ) { call.remove(person.identity) }
            ]
        }
        .sheet(isPresented: $showsAudioSettings) {
            CallAudioSheet()
        }
        .fullScreenCover(isPresented: $call.showsViewer) {
            CallScreenViewer().environment(store)
        }
        // VoiceOver is told who comes and who goes.
        .onChange(of: state.peers.map(\.identity)) { old, new in
            guard state.phase == .connected else { return }
            for id in Set(new).subtracting(old) where id != state.me?.identity {
                if let name = state.peers.first(where: { $0.identity == id })?.name {
                    UIAccessibility.post(notification: .announcement, argument: String(localized: "\(name) a rejoint le salon"))
                }
            }
            for id in Set(old).subtracting(new) {
                if let name = knownPeople[id] { UIAccessibility.post(notification: .announcement, argument: String(localized: "\(name) a quitté le salon")) }
            }
        }
        .onChange(of: state.peers, initial: true) { _, peers in
            for peer in peers { knownPeople[peer.identity] = peer.name }
        }
    }

    // MARK: Header and banners

    private var sharers: [CallPeer] { state.sharers.filter { !$0.isLocal } }

    private var statusText: String {
        switch state.phase {
        case .idle: ""
        case .joining: String(localized: "Connexion…")
        case .connected:
            state.peers.count <= 1
                ? String(localized: "Connecté")
                : String(localized: "Connecté · \(state.peers.count) personnes")
        case .reconnecting: String(localized: "Reconnexion…")
        case .ended: String(localized: "Déconnecté")
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Button {
                call.showsScreen = false
            } label: {
                Image(systemName: "chevron.down")
                    .plimailFont(18, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Réduire l'appel"))
            .accessibilityIdentifier("callMinimize")
            VStack(alignment: .leading, spacing: 0) {
                Text(state.roomName).plimailFont(18, weight: .semibold).foregroundStyle(Color.ink).lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("callTitle")
                Text(statusText).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                    .accessibilityIdentifier("callStatus")
            }
            Spacer(minLength: 0)
            Button {
                showsAudioSettings = true
            } label: {
                Image(systemName: "slider.horizontal.3")
                    .plimailFont(18, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Réglages audio de l'appel"))
            .accessibilityIdentifier("callAudioSettings")
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }

    @ViewBuilder private var banners: some View {
        VStack(spacing: 8) {
            if state.phase == .reconnecting {
                banner(String(localized: "Reconnexion…"), symbol: "wifi.exclamationmark", id: "callReconnecting")
            }
            if let notice = state.notice {
                banner(notice.text, symbol: "exclamationmark.triangle", id: "callNotice") { call.dismissNotice() }
            }
            if state.interrupted {
                Button {
                    call.resumeAudio()
                } label: {
                    Text("Reprendre l'audio")
                        .plimailFont(15, weight: .semibold)
                        .foregroundStyle(Color.onPrimary)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Color.primaryFill, in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("callResumeAudio")
            }
            if let text = call.actionError {
                banner(text, symbol: "exclamationmark.triangle", id: "callActionError") { call.dismissActionError() }
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 6)
    }

    private func banner(_ text: String, symbol: String, id: String, dismiss: (() -> Void)? = nil) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: symbol).plimailFont(15, weight: .semibold).foregroundStyle(Color.warningInk)
                .frame(height: 22)
            Text(text).plimailFont(14).foregroundStyle(Color.ink).frame(maxWidth: .infinity, alignment: .leading)
            if let dismiss {
                Button(action: dismiss) {
                    Image(systemName: "xmark").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Fermer"))
                .accessibilityIdentifier(id + "Close")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.warning.opacity(0.18), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(text)
        .accessibilityIdentifier(id)
    }

    private func ended(_ reason: CallEndReason) -> some View {
        VStack(spacing: 16) {
            Spacer()
            Image(systemName: "phone.down.fill").plimailFont(30, weight: .light).foregroundStyle(Color.ink3)
                .accessibilityHidden(true)
            Text(reason.text)
                .plimailFont(16)
                .foregroundStyle(Color.ink)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
                .accessibilityIdentifier("callEndedText")
            Button {
                call.dismissEnded()
            } label: {
                Text("Fermer")
                    .plimailFont(16, weight: .semibold)
                    .foregroundStyle(Color.onPrimary)
                    .frame(width: 160, height: 48)
                    .background(Color.primaryFill, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("callEndedClose")
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: Screens and people

    private var sharesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Écrans partagés").plimailFont(13, weight: .medium).foregroundStyle(Color.ink2)
                .accessibilityAddTraits(.isHeader)
            ForEach(sharers) { person in
                Button {
                    call.watch(person.identity)
                    call.showsViewer = true
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "rectangle.on.rectangle").plimailFont(16).foregroundStyle(Color.info)
                        Text(String(localized: "Écran de \(person.name)")).plimailFont(15, weight: .medium).foregroundStyle(Color.ink)
                        Spacer()
                        Text("Afficher").plimailFont(14, weight: .medium).foregroundStyle(Color.info)
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 52)
                    .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Afficher l'écran de \(person.name)"))
                .accessibilityIdentifier("callWatch-\(person.name)")
            }
        }
    }

    private var peopleSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Participants").plimailFont(13, weight: .medium).foregroundStyle(Color.ink2)
                .accessibilityAddTraits(.isHeader)
            if state.peers.isEmpty {
                Text(state.phase == .joining ? String(localized: "Connexion…") : String(localized: "Personne dans le salon pour le moment."))
                    .plimailFont(15).foregroundStyle(Color.ink2).padding(.vertical, 12)
            }
            ForEach(state.peers) { person in
                personRow(person)
            }
        }
    }

    private func personRow(_ person: CallPeer) -> some View {
        let speaking = person.isSpeaking && !person.isMuted
        // Read so that the tile is drawn again when a camera picture arrives or goes.
        let _ = call.cameraRevision
        return VStack(spacing: 0) {
            HStack(spacing: 12) {
                if person.hasCamera, let picture = call.cameraView(for: person) {
                    // The picture replaces the avatar (cover, 16:9); the ring, the name and the muted icon stay.
                    picture
                        .frame(width: 112, height: 63)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                        .overlay(
                            RoundedRectangle(cornerRadius: 10).stroke(speaking ? speakingGreen : Color.clear, lineWidth: 3)
                        )
                        .accessibilityHidden(true)
                        .accessibilityIdentifier("callCameraTile-\(person.name)")
                } else {
                    InitialAvatar(initial: String(person.name.first ?? "?").uppercased(), size: 44)
                        .padding(3)
                        .overlay(Circle().stroke(speaking ? speakingGreen : Color.clear, lineWidth: 3))
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 0) {
                    Text(person.isLocal ? String(localized: "\(person.name) (vous)") : person.name)
                        .plimailFont(16, weight: .medium).foregroundStyle(Color.ink).lineLimit(1)
                    if person.isBot { botLines(person) }
                }
                Spacer(minLength: 0)
                if person.isMuted {
                    Image(systemName: "mic.slash.fill").plimailFont(14).foregroundStyle(Color.ink3)
                }
                if person.isSharingScreen {
                    Image(systemName: "rectangle.on.rectangle").plimailFont(14).foregroundStyle(Color.info)
                }
                if person.isLocal, person.hasCamera, state.cameraEnabled {
                    Button {
                        call.switchCamera()
                    } label: {
                        Image(systemName: "camera.rotate")
                            .plimailFont(16, weight: .semibold)
                            .foregroundStyle(Color.ink2)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(state.cameraBusy)
                    .accessibilityLabel(String(localized: "Changer de caméra"))
                    .accessibilityIdentifier("callSwitchCamera")
                }
                if !person.isLocal {
                    ThemedMenu(sections: { [MenuSection(personActions(person))] }) {
                        Image(systemName: "ellipsis")
                            .plimailFont(16, weight: .semibold)
                            .foregroundStyle(Color.ink2)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(String(localized: "Actions pour \(person.name)"))
                    .accessibilityIdentifier("callPersonMenu-\(person.name)")
                }
            }
            .frame(minHeight: 56)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(personLabel(person))
            .accessibilityIdentifier("callPerson-\(person.name)")
            if volumeFor == person.identity, !person.isLocal {
                HStack(spacing: 10) {
                    Image(systemName: "speaker.fill").plimailFont(12).foregroundStyle(Color.ink3)
                    Slider(
                        value: Binding(
                            get: { state.volume(of: person.identity) },
                            set: { call.setVolume($0, of: person.identity) }), in: 0...1
                    )
                    .accessibilityLabel(String(localized: "Volume de \(person.name)"))
                    .accessibilityValue("\(Int((state.volume(of: person.identity) * 100).rounded())) %")
                    .accessibilityIdentifier("callVolume-\(person.name)")
                    Image(systemName: "speaker.wave.3.fill").plimailFont(12).foregroundStyle(Color.ink3)
                }
                .padding(.leading, 58)
                .padding(.bottom, 6)
            }
        }
    }

    /// What a bot shows under its name: its badge, and what it plays with the page to open when it gives one.
    @ViewBuilder
    private func botLines(_ person: CallPeer) -> some View {
        BotBadge()
        if let status = botStatus(person) {
            if let link = status.link {
                Link(destination: link) {
                    Text(status.text).plimailFont(13).foregroundStyle(Color.info).underline().lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                .accessibilityHint(String(localized: "Ouvre la page dans le navigateur"))
                .accessibilityIdentifier("callBotLink-\(person.name)")
            } else {
                Text(status.text).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(2)
                    .accessibilityIdentifier("callBotStatus-\(person.name)")
            }
        }
    }

    private func botStatus(_ person: CallPeer) -> ChatBotStatus? {
        call.room?.participants.first { $0.identity == person.identity }?.status
    }

    private func personLabel(_ person: CallPeer) -> String {
        var parts = [person.isLocal ? String(localized: "\(person.name), vous") : person.name]
        if person.isBot { parts.append(String(localized: "Bot")) }
        if person.isBot, let text = botStatus(person)?.text { parts.append(text) }
        if person.isSpeaking && !person.isMuted { parts.append(String(localized: "Parle")) }
        if person.isMuted { parts.append(String(localized: "Micro coupé")) }
        if person.isSharingScreen { parts.append(String(localized: "Partage son écran")) }
        if person.hasCamera { parts.append(String(localized: "Caméra allumée")) }
        return parts.joined(separator: ", ")
    }

    private func personActions(_ person: CallPeer) -> [MenuAction] {
        var actions = [
            MenuAction(
                title: String(localized: "Volume"), symbol: "speaker.wave.2", checked: volumeFor == person.identity,
                identifier: "callVolumeAction"
            ) { volumeFor = volumeFor == person.identity ? nil : person.identity }
        ]
        if person.isSharingScreen {
            actions.append(
                MenuAction(
                    title: String(localized: "Afficher l'écran de \(person.name)"), symbol: "rectangle.on.rectangle",
                    identifier: "callWatchAction"
                ) {
                    call.watch(person.identity)
                    call.showsViewer = true
                })
        }
        if call.canManage {
            if !person.isMuted {
                actions.append(
                    MenuAction(
                        title: String(localized: "Couper son micro"), symbol: "mic.slash", identifier: "callMuteAction"
                    ) { call.mute(person.identity) })
            }
            actions.append(
                MenuAction(
                    title: String(localized: "Retirer du salon"), symbol: "person.fill.xmark", role: .destructive,
                    identifier: "callRemoveAction"
                ) { removing = person })
        }
        return actions
    }

    // MARK: Controls

    private var controls: some View {
        HStack(spacing: 10) {
            roundButton(
                symbol: state.micEnabled ? "mic.fill" : "mic.slash.fill", filled: state.micEnabled && !state.deafened,
                label: state.micEnabled ? String(localized: "Couper le micro") : String(localized: "Réactiver le micro"),
                id: "callMic"
            ) { call.toggleMicrophone() }
            roundButton(
                symbol: state.deafened ? "speaker.slash.fill" : "speaker.wave.2.fill", filled: !state.deafened,
                label: state.deafened ? String(localized: "Réactiver le son") : String(localized: "Couper le son"),
                id: "callDeafen"
            ) { call.toggleDeafened() }
            roundButton(
                symbol: state.cameraEnabled ? "video.fill" : "video.slash.fill", filled: state.cameraEnabled,
                label: state.cameraEnabled ? String(localized: "Couper la caméra") : String(localized: "Activer la caméra"),
                id: "callCamera"
            ) { call.toggleCamera() }
            routeMenu
            roundButton(
                symbol: "phone.down.fill", filled: true, label: String(localized: "Quitter le salon"), id: "callLeave",
                tint: PresenceDot.color(.dnd)
            ) { call.leave() }
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
        .background(Color.surface.ignoresSafeArea(edges: .bottom))
    }

    private var routeMenu: some View {
        let audio = call.audio
        return ThemedMenu(sections: {
            [
                MenuSection(
                    audio.routes.map { route in
                        MenuAction(
                            title: route.name, symbol: route.symbol, checked: route.id == audio.current?.id,
                            identifier: "callRoute-\(route.id)"
                        ) { audio.choose(route) }
                    })
            ]
        }) {
            circle(symbol: audio.current?.symbol ?? "speaker.wave.2", filled: false, tint: nil)
        }
        .accessibilityLabel(String(localized: "Sortie audio"))
        .accessibilityValue(audio.current?.name ?? "")
        .accessibilityIdentifier("callRoute")
    }

    private func roundButton(
        symbol: String, filled: Bool, label: String, id: String, tint: Color? = nil, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) { circle(symbol: symbol, filled: filled, tint: tint) }
            .buttonStyle(.plain)
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
    }

    private func circle(symbol: String, filled: Bool, tint: Color?) -> some View {
        Image(systemName: symbol)
            .plimailFont(20, weight: .semibold)
            .foregroundStyle(tint != nil ? Color.white : (filled ? Color.onPrimary : Color.ink))
            .frame(width: 50, height: 50)
            .background(tint ?? (filled ? Color.primaryFill : Color.surface2), in: Circle())
            .contentShape(Circle())
    }
}

// MARK: The bar over the other screens

/// The call on every other screen: where it is, whether the microphone is open, and the way back to it and out of it.
struct CallBar: View {
    @Bindable private var call = CallCenter.shared

    var body: some View {
        let state = call.state
        if let reason = state.endReason {
            HStack(spacing: 10) {
                Image(systemName: "phone.down.fill").plimailFont(14).foregroundStyle(Color.warningInk)
                Text(reason.text).plimailFont(14).foregroundStyle(Color.ink).lineLimit(2)
                Spacer(minLength: 0)
                Button {
                    call.dismissEnded()
                } label: {
                    Image(systemName: "xmark").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Fermer"))
                .accessibilityIdentifier("callBarDismiss")
            }
            .padding(.leading, 16)
            .padding(.trailing, 4)
            .background(Color.warning.opacity(0.18))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("callBarEnded")
        } else if state.isActive {
            HStack(spacing: 8) {
                Button {
                    call.showsScreen = true
                } label: {
                    HStack(spacing: 8) {
                        Circle().fill(state.phase == .connected ? speakingGreen : Color.warning).frame(width: 9, height: 9)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(state.roomName).plimailFont(14, weight: .semibold).lineLimit(1)
                            Text(subtitle(state)).plimailFont(12).lineLimit(1).opacity(0.8)
                        }
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Color.onPrimary)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Appel en cours : \(state.roomName). \(subtitle(state))"))
                .accessibilityHint(String(localized: "Ouvrir le salon"))
                .accessibilityIdentifier("callBarOpen")
                barButton(symbol: state.micEnabled ? "mic.fill" : "mic.slash.fill",
                    label: state.micEnabled ? String(localized: "Couper le micro") : String(localized: "Réactiver le micro"),
                    id: "callBarMic") { call.toggleMicrophone() }
                barButton(symbol: "phone.down.fill", label: String(localized: "Quitter le salon"), id: "callBarLeave") {
                    call.leave()
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, 6)
            .frame(minHeight: 48)
            .background(Color.primaryFill)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("callBar")
        }
    }

    private func subtitle(_ state: RoomCallState) -> String {
        switch state.phase {
        case .joining: String(localized: "Connexion…")
        case .reconnecting: String(localized: "Reconnexion…")
        default: state.micEnabled ? String(localized: "Micro ouvert") : String(localized: "Micro coupé")
        }
    }

    private func barButton(symbol: String, label: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).plimailFont(16, weight: .semibold).foregroundStyle(Color.onPrimary)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

// MARK: Watching a shared screen

/// Someone's shared screen, big: pinch to zoom, drag when zoomed, double tap to zoom or reset, tap to hide the buttons
/// (full screen), and a button to turn the phone to landscape. Rotating the phone works too.
struct CallScreenViewer: View {
    @Bindable private var call = CallCenter.shared
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var chromeHidden = false
    @State private var scale: CGFloat = 1
    @State private var lastScale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var lastOffset: CGSize = .zero

    private var identity: String? { call.state.watching }
    private var title: String {
        let name = call.state.peers.first { $0.identity == identity }?.name ?? ""
        return String(localized: "Écran de \(name)")
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.black.ignoresSafeArea()
                if let identity {
                    call.screenView(identity: identity)
                        .scaleEffect(scale)
                        .offset(offset)
                        .gesture(zoom(in: geometry.size))
                        .simultaneousGesture(pan(in: geometry.size))
                        .onTapGesture(count: 2) { withAnimation(.snappy) { toggleZoom() } }
                        .onTapGesture { withAnimation(.easeInOut(duration: 0.15)) { chromeHidden.toggle() } }
                        .accessibilityLabel(title)
                        .accessibilityIdentifier("callViewerSurface")
                }
            }
            .overlay(alignment: .top) { if !chromeHidden { topBar } }
        }
        .statusBarHidden(chromeHidden)
        .persistentSystemOverlays(chromeHidden ? .hidden : .automatic)
        .onDisappear {
            // Back out of the viewer: the phone stops receiving the screen, and turns upright again.
            call.watch(nil)
            Orientation.request(landscape: false)
        }
    }

    private var topBar: some View {
        HStack(spacing: 4) {
            barButton("xmark", String(localized: "Fermer l'écran partagé"), "callViewerClose") {
                call.watch(nil)
            }
            Text(title).plimailFont(15, weight: .semibold).foregroundStyle(.white).lineLimit(1)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            barButton("arrow.triangle.2.circlepath", String(localized: "Tourner l'écran"), "callViewerRotate") {
                Orientation.request(landscape: verticalSizeClass != .compact)
            }
            barButton(
                "arrow.up.left.and.arrow.down.right", String(localized: "Plein écran"), "callViewerFullscreen"
            ) { withAnimation(.easeInOut(duration: 0.15)) { chromeHidden = true } }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Color.black.opacity(0.55))
    }

    private func barButton(_ symbol: String, _ label: String, _ id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).plimailFont(16, weight: .semibold).foregroundStyle(.white)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }

    private func zoom(in size: CGSize) -> some Gesture {
        MagnifyGesture()
            .onChanged { value in
                scale = min(6, max(1, lastScale * value.magnification))
                offset = clamped(offset, in: size)
            }
            .onEnded { _ in
                lastScale = scale
                lastOffset = offset
            }
    }

    private func pan(in size: CGSize) -> some Gesture {
        DragGesture()
            .onChanged { value in
                guard scale > 1 else { return }
                offset = clamped(
                    CGSize(width: lastOffset.width + value.translation.width, height: lastOffset.height + value.translation.height),
                    in: size)
            }
            .onEnded { _ in lastOffset = offset }
    }

    /// The picture cannot be dragged past its own edges.
    private func clamped(_ value: CGSize, in size: CGSize) -> CGSize {
        let limitX = size.width * (scale - 1) / 2
        let limitY = size.height * (scale - 1) / 2
        return CGSize(width: min(limitX, max(-limitX, value.width)), height: min(limitY, max(-limitY, value.height)))
    }

    private func toggleZoom() {
        if scale > 1 {
            scale = 1
            lastScale = 1
            offset = .zero
            lastOffset = .zero
        } else {
            scale = 2.5
            lastScale = 2.5
        }
    }
}

/// Asks the window for portrait or landscape (the app lets both: the viewer only offers the turn).
@MainActor
enum Orientation {
    static func request(landscape: Bool) {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        let mask: UIInterfaceOrientationMask = landscape ? .landscape : .portrait
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
    }
}
