import AVFoundation
import SwiftUI
import UIKit

/// The voice settings of the call: the noise filter switch, and the way into Apple's own microphone modes. The words say
/// what each really does: the filter is software and mostly takes away steady noise; the strongest filter against a keyboard
/// is Apple's Voice Isolation, which only the system can switch on.
struct CallAudioSheet: View {
    @Bindable private var call = CallCenter.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var mode = Self.currentMode()

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Text("Audio de l'appel").plimailFont(18, weight: .semibold).foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark").plimailFont(14, weight: .semibold).foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Fermer"))
                .accessibilityIdentifier("callAudioClose")
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("Réduction de bruit").plimailFont(16).foregroundStyle(Color.ink)
                    Spacer()
                    Toggle(
                        "Réduction de bruit",
                        isOn: Binding(get: { call.state.noiseReduction }, set: { call.setNoiseReduction($0) })
                    )
                    .labelsHidden()
                    .tint(Color.info)
                    .accessibilityIdentifier("callNoiseReduction")
                }
                .frame(minHeight: 44)
                Text(
                    "Ajoute un filtre de bruit à votre voix, en plus du traitement de l'iPhone, qui supprime déjà l'écho. Il atténue surtout les bruits réguliers (ventilateur, fond sonore), moins les touches du clavier. Le changement coupe le micro une fraction de seconde ; un micro coupé reste coupé."
                )
                .plimailFont(13).foregroundStyle(Color.ink2)
                .fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            VStack(alignment: .leading, spacing: 6) {
                Button {
                    AVCaptureDevice.showSystemUserInterface(.microphoneModes)
                } label: {
                    HStack {
                        Image(systemName: "waveform.badge.mic").plimailFont(16).foregroundStyle(Color.info)
                        Text("Modes du micro de l'iPhone").plimailFont(16).foregroundStyle(Color.ink)
                        Spacer()
                        Text(modeName).plimailFont(14).foregroundStyle(Color.ink2)
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("callMicrophoneModes")
                Text(
                    "Ouvre le choix du système. « Isolement de la voix » est le filtre le plus efficace contre le clavier et les clics : il ne garde que la voix. Il faut un iPhone XS ou plus récent, et le micro allumé dans l'appel (sinon le choix n'apparaît pas). Le réglage est propre à l'app et iOS s'en souvient."
                )
                .plimailFont(13).foregroundStyle(Color.ink2)
                .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .padding(.bottom, 16)
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.medium, .large])
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { mode = Self.currentMode() }
        }
        .accessibilityIdentifier("callAudioSheet")
    }

    /// The mode in force now, as iOS reports it (it changes when the user picks one in the system sheet).
    private static func currentMode() -> AVCaptureDevice.MicrophoneMode { AVCaptureDevice.activeMicrophoneMode }

    private var modeName: String {
        switch mode {
        case .standard: String(localized: "Standard")
        case .wideSpectrum: String(localized: "Spectre large")
        case .voiceIsolation: String(localized: "Isolement de la voix")
        @unknown default: ""
        }
    }
}
