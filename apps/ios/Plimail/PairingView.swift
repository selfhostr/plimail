import PlimailKit
import SwiftUI

/// After scanning a browser's pairing QR: the browser now shows this phone and asks to approve it. The phone
/// waits for the token (`auth.qrPairExchange`), or the user cancels.
struct PairingView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        // Scrolls when the screen is too short for it (landscape, large text).
        GeometryReader { proxy in
            ScrollView {
                VStack(spacing: 0) {
                    Spacer()
                    VStack(spacing: 16) {
                        Image(systemName: "laptopcomputer.and.iphone")
                            .plimailFont(30)
                            .frame(width: 64, height: 64)
                            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 20))
                            .accessibilityHidden(true)
                        Text("Confirmez sur votre ordinateur")
                            .plimailFont(22, weight: .semibold)
                            .multilineTextAlignment(.center)
                            .accessibilityIdentifier("pairingTitle")
                        Text("Plimail affiche ce téléphone sur l'ordinateur. Vérifiez son nom, puis approuvez la connexion.")
                            .plimailFont(15)
                            .lineSpacing(3)
                            .foregroundStyle(Color.ink2)
                            .multilineTextAlignment(.center)
                    }
                    Card(radius: 16) {
                        PairingRow(label: String(localized: "Ce téléphone"), value: AppModel.deviceName)
                        PairingRow(label: String(localized: "Serveur"), value: model.serverHost)
                    }
                    .padding(.top, 28)
                    ProgressView().tint(Color.ink2).padding(.top, 28)
                    Spacer()
                    Button(String(localized: "Annuler")) { model.cancelPairing() }
                        .buttonStyle(SecondaryButtonStyle())
                        .accessibilityIdentifier("cancelPairingButton")
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 16)
                .frame(minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
    }
}

private struct PairingRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack(spacing: 16) {
            Text(label).plimailFont(14).foregroundStyle(Color.ink2)
            Spacer()
            Text(value).plimailFont(14).lineLimit(1).truncationMode(.middle)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
        .overlay(alignment: .bottom) { RowDivider() }
        .accessibilityElement(children: .combine)
    }
}

#Preview("Appairage") {
    PairingView().previewEnvironment()
}
