import PlimailKit
import SwiftUI

/// docs/design/mobile/Approve.dc.html, with the wording specs/api/auth.md requires: the address and place in large
/// text, the time of the request, the account, and the warning against codes sent by someone else. Nothing is
/// approved without a tap; the PIN is asked when the account has one. "Refuser" also answers "this was not me".
struct ApproveView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let requestId: String
    @State private var request: LoginRequest?
    @State private var pin = ""
    @State private var failure: String?
    @State private var working = false
    @State private var gone = false

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 14) {
                    Image(systemName: "laptopcomputer")
                        .plimailFont(28)
                        .frame(width: 64, height: 64)
                        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 20))
                        .accessibilityHidden(true)
                    Text("Se connecter sur cet ordinateur ?")
                        .plimailFont(22, weight: .semibold)
                        .multilineTextAlignment(.center)
                        .accessibilityIdentifier("approveTitle")
                    Text(
                        "Approuvez seulement si c'est vous qui vous connectez, sur un appareil devant vous. Plimail ne vous demande jamais de scanner un code que quelqu'un vous a envoyé."
                    )
                    .plimailFont(15)
                    .lineSpacing(3)
                    .foregroundStyle(Color.ink2)
                    .multilineTextAlignment(.center)
                }
                if let request {
                    details(request)
                } else if failure == nil {
                    ProgressView().tint(Color.ink2).frame(minHeight: 120)
                }
                if let failure {
                    ErrorText(message: failure).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 48)
            .padding(.bottom, 24)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { buttons }
        .background(Color.canvas.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .interactiveDismissDisabled(working)
        .task { await load() }
    }

    @ViewBuilder private func details(_ request: LoginRequest) -> some View {
        VStack(spacing: 6) {
            Text(request.ip ?? String(localized: "Adresse inconnue"))
                .plimailFont(28, weight: .semibold, digits: true)
                .textSelection(.enabled)
                .accessibilityIdentifier("approveAddress")
            if let place = request.place {
                Text(place).plimailFont(17).foregroundStyle(Color.inkBody)
            }
        }
        Card(radius: 16) {
            DetailLine(label: String(localized: "Navigateur"), value: request.device ?? String(localized: "Inconnu"))
            DetailLine(label: String(localized: "Compte"), value: store.user.username)
            DetailLine(
                label: String(localized: "Demandé"),
                value: request.createdAt.map { $0.formatted(.relative(presentation: .named)) } ?? "")
        }
        if !request.sameNetwork {
            Warning(text: String(localized: "Cet ordinateur n'est pas sur le même réseau que ce téléphone."))
        }
        Warning(text: String(localized: "Quelqu'un vous a envoyé ce code ? Refusez."))
        if let agent = request.userAgent {
            DisclosureGroup("Signalé par l'appareil qui demande") {
                Text(agent)
                    .plimailFont(12, design: .monospaced)
                    .foregroundStyle(Color.ink2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 6)
            }
            .plimailFont(13)
            .foregroundStyle(Color.ink2)
            .tint(Color.ink2)
        }
    }

    /// The PIN with them: at the end of the page it slid under the buttons, and « Approuver » stayed grey for no visible
    /// reason.
    private var buttons: some View {
        VStack(spacing: 12) {
            if request?.pinRequired == true {
                FieldBox(label: "Votre code PIN") {
                    SecureField("", text: $pin)
                        .keyboardType(.numberPad)
                        .textContentType(.oneTimeCode)
                        .accessibilityIdentifier("approvePinField")
                }
            }
            Button {
                Task { await approve() }
            } label: {
                if working { ProgressView().tint(Color.onPrimary) } else { Text("Approuver") }
            }
            .buttonStyle(PrimaryButtonStyle())
            .disabled(!canApprove)
            .accessibilityIdentifier("approveButton")
            Button {
                Task { await deny() }
            } label: {
                Text("Refuser").foregroundStyle(Color.warningInk)
            }
            .buttonStyle(SecondaryButtonStyle())
            .disabled(working || request == nil && !gone)
            .accessibilityIdentifier("denyButton")
        }
        .padding(.horizontal, 24)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .background(Color.canvas.ignoresSafeArea(edges: .bottom))
    }

    private var canApprove: Bool {
        guard let request, !working, !gone else { return false }
        return !request.pinRequired || pin.filter(\.isNumber).count >= 4
    }

    private func load() async {
        let store = self.store
        let model = self.model
        do {
            request = try await store.client.scanLogin(id: requestId)
        } catch {
            gone = true
            failure = Self.message(for: error) ?? model.failure(error)
        }
    }

    private func approve() async {
        let store = self.store
        let model = self.model
        working = true
        defer { working = false }
        do {
            try await store.client.approveLogin(id: requestId, pin: request?.pinRequired == true ? pin : nil)
            dismiss()
            store.show(String(localized: "Ordinateur connecté"))
        } catch {
            if case PlimailError.rejected(let code, _) = error, code == "wrong_pin" {
                pin = ""
            } else if case PlimailError.rejected = error {
                gone = true
            }
            failure = Self.message(for: error) ?? model.failure(error)
        }
    }

    private func deny() async {
        let store = self.store
        working = true
        defer { working = false }
        if !gone { try? await store.client.denyLogin(id: requestId) }
        dismiss()
        store.show(String(localized: "Connexion refusée"))
    }

    static func message(for error: any Error) -> String? {
        guard case PlimailError.rejected(let code, _) = error else { return nil }
        switch code {
        case "wrong_pin": return String(localized: "Code PIN incorrect.")
        case "pin_required": return String(localized: "Saisissez votre code PIN.")
        case "expired": return String(localized: "Cette demande a expiré ou a déjà servi. Affichez un nouveau QR code.")
        case "already_decided": return String(localized: "Cette demande a déjà reçu une réponse.")
        case "mfa_required":
            return String(localized: "Activez la double authentification dans Plimail avant d'approuver une connexion.")
        case "tooManyRequests": return String(localized: "Trop d'essais : la demande est annulée.")
        default: return nil
        }
    }
}

private struct DetailLine: View {
    let label: String
    let value: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            Text(label).plimailFont(14).foregroundStyle(Color.ink2)
            Spacer()
            Text(value).plimailFont(14).multilineTextAlignment(.trailing)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .overlay(alignment: .bottom) { RowDivider() }
        .accessibilityElement(children: .combine)
    }
}

/// The advisory band of the mockup.
private struct Warning: View {
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle").plimailFont(14)
            Text(text).plimailFont(13).lineSpacing(2)
            Spacer(minLength: 0)
        }
        .foregroundStyle(Color.advisory)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(Color.advisory.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
    }
}

#Preview("Approuver") {
    ApproveView(requestId: "r").previewEnvironment()
}
