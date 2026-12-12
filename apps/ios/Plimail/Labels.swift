import PlimailKit
import SwiftUI

/// What the labels of a message become when some are added and some removed (the web's `withLabels`).
enum LabelEdit {
    static func apply(_ labels: [String]?, add: [String], remove: [String]) -> [String] {
        let dropped = Set(remove)
        var result = (labels ?? []).filter { !dropped.contains($0) }
        for id in add where !result.contains(id) { result.append(id) }
        return result
    }
}

/// A label on a row or in the reader: its colour, then its name.
struct LabelChip: View {
    let label: MailLabel

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(Color(accountHex: label.color) ?? Color.ink3).frame(width: 7, height: 7)
            Text(label.name).plimailFont(12).foregroundStyle(Color.ink2).lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill(Color.selected.opacity(0.6)))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Étiquette \(label.name)"))
    }
}

/// The labels of a message, side by side and wrapped onto further lines when they do not fit.
struct LabelChips: View {
    let labels: [MailLabel]

    var body: some View {
        if !labels.isEmpty {
            LabelFlow(spacing: 6) {
                ForEach(labels) { LabelChip(label: $0) }
            }
        }
    }
}

/// Wraps its children from line to line.
private struct LabelFlow: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        arrange(width: proposal.width ?? .infinity, subviews: subviews).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let placed = arrange(width: bounds.width, subviews: subviews)
        for (index, origin) in placed.origins.enumerated() {
            subviews[index].place(
                at: CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y), proposal: .unspecified)
        }
    }

    private func arrange(width: CGFloat, subviews: Subviews) -> (size: CGSize, origins: [CGPoint]) {
        var origins: [CGPoint] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var lineHeight: CGFloat = 0
        var widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                x = 0
                y += lineHeight + spacing
                lineHeight = 0
            }
            origins.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            widest = max(widest, x - spacing)
            lineHeight = max(lineHeight, size.height)
        }
        return (CGSize(width: widest, height: y + lineHeight), origins)
    }
}

/// « Étiquettes » of one or several messages: a tap cycles a label through put on, taken off and left as it is
/// (for a label only some of the messages have). « Terminé » hands the difference to `apply`.
struct LabelPickerSheet: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// The labels each message has now.
    let current: [[String]]
    let apply: (_ add: [String], _ remove: [String]) -> Void
    /// true: on all of them; false: on none; nil: on some, and left so.
    @State private var choice: [String: Bool?] = [:]

    private func state(_ id: String) -> Bool? {
        let have = current.filter { $0.contains(id) }.count
        if have == 0 { return false }
        return have == current.count ? true : nil
    }

    private func chosen(_ id: String) -> Bool? {
        if let set = choice[id] { return set }
        return state(id)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                if store.labels.isEmpty {
                    EmptyState(text: String(localized: "Aucune étiquette. Créez-en depuis le web."))
                        .frame(maxWidth: .infinity)
                } else {
                    Card {
                        ForEach(store.labels) { label in
                            Button { toggle(label.id) } label: {
                                HStack(spacing: 12) {
                                    Circle().fill(Color(accountHex: label.color) ?? Color.ink3).frame(width: 10, height: 10)
                                    Text(label.name).plimailFont(16).foregroundStyle(Color.ink)
                                    Spacer()
                                    mark(chosen(label.id))
                                }
                                .padding(.horizontal, 14)
                                .frame(minHeight: 48)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .overlay(alignment: .bottom) { RowDivider() }
                            .accessibilityIdentifier("label-\(label.name)")
                        }
                    }
                    .padding(16)
                }
            }
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle("Étiquettes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Terminé") { finish() }.disabled(store.labels.isEmpty) }
            }
        }
        .task { await store.loadLabels() }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func mark(_ value: Bool?) -> some View {
        if let value {
            if value { Image(systemName: "checkmark").foregroundStyle(Color.info) }
        } else {
            Image(systemName: "minus").foregroundStyle(Color.ink2)
        }
    }

    private func toggle(_ id: String) {
        choice[id] = (chosen(id) == true) ? false : true
    }

    private func finish() {
        var add: [String] = []
        var remove: [String] = []
        for label in store.labels {
            guard let set = choice[label.id] else { continue }
            if set == true, state(label.id) != true { add.append(label.id) }
            if set == false, state(label.id) != false { remove.append(label.id) }
        }
        dismiss()
        if !add.isEmpty || !remove.isEmpty { apply(add, remove) }
    }
}
