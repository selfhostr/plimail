import PlimailShare
import SwiftUI

/// Where a share goes, as sections of a list: « Nouveau mail », then the channels and the people, the most recent first,
/// with a search. Compiled in the share extension and in the app (project.yml), which shows it once unlocked.
struct SharePlacePicker: View {
    let directory: ShareDirectory
    @Binding var selection: ShareJob.Destination?
    @State private var query = ""

    var body: some View {
        Section {
            choice(.mail, symbol: "square.and.pencil", name: String(localized: "Nouveau mail"), identifier: "shareToMail")
            if directory.isLocked, directory.hasChat {
                choice(
                    .undecided, symbol: "bubble.left.and.bubble.right", name: String(localized: "Une conversation"),
                    detail: String(localized: "À choisir dans Plimail, une fois déverrouillé"), identifier: "shareToChat")
            }
        }
        if !directory.isLocked, directory.hasChat {
            let found = ShareSearch.matching(query, in: directory.places)
            Section("Messagerie") {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                    TextField("Rechercher une personne ou un salon", text: $query)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .accessibilityIdentifier("shareSearch")
                }
                ForEach(found) { place in
                    choice(place.destination, symbol: place.isPerson ? "person" : "number", name: place.name, detail: place.isExternal == true ? String(localized: "Externe") : nil,
                        identifier: "sharePlace")
                }
                if found.isEmpty { Text("Aucun résultat").foregroundStyle(.secondary) }
            }
        }
    }

    private func choice(
        _ destination: ShareJob.Destination, symbol: String, name: String, detail: String? = nil, identifier: String
    ) -> some View {
        Button {
            selection = destination
        } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol).foregroundStyle(.secondary).frame(width: 24).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).lineLimit(1)
                    if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary) }
                }
                Spacer(minLength: 0)
                if selection == destination { Image(systemName: "checkmark").accessibilityHidden(true) }
            }
            .foregroundStyle(.primary)
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selection == destination ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }
}
