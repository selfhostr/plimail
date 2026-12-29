import QuickLook
import SwiftUI

/// The bar of everything that shows a file: the round cross that closes, the file's name, the round share button. It stands over
/// the document, not in it: QuickLook hides its own bar at the first tap, and with it the only way out.
struct PreviewHeader: View {
    let title: String
    var closeIdentifier = "previewClose"
    /// The share sheet cannot open yet (the picture is on its way).
    var preparing = false
    let close: () -> Void
    let share: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            IconButton(symbol: "xmark", label: String(localized: "Fermer"), size: 16, filled: true, action: close)
                .accessibilityIdentifier(closeIdentifier)
            Text(title)
                .plimailFont(15, weight: .semibold)
                .foregroundStyle(Color.ink)
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: .infinity)
                .accessibilityAddTraits(.isHeader)
            IconButton(symbol: "square.and.arrow.up", label: String(localized: "Partager"), size: 16, filled: true, action: share)
                .disabled(preparing)
                .accessibilityIdentifier("previewShare")
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 56)
        .background(Color.canvas.ignoresSafeArea(edges: [.top, .horizontal]))
        .overlay(alignment: .bottom) { RowDivider() }
    }
}

/// A file in QuickLook under the app's bar.
struct FilePreview: View {
    let url: URL
    /// The file went to another app, which may still read it once this screen is closed: it must not be removed yet.
    var onShare: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @State private var shared: SharedFile?

    var body: some View {
        VStack(spacing: 0) {
            PreviewHeader(title: url.lastPathComponent, close: { dismiss() }) {
                onShare()
                shared = SharedFile(url: url)
            }
            QuickLookPane(url: url)
                .ignoresSafeArea(edges: .bottom)
        }
        .background(Color.canvas.ignoresSafeArea())
        .sheet(item: $shared) { file in ActivitySheet(url: file.url).presentationDetents([.medium, .large]) }
    }
}

private struct QuickLookPane: UIViewControllerRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let item: URL
        init(url: URL) { item = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
            item as NSURL
        }
    }
}

/// The system share sheet for a file.
struct ActivitySheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct SharedFile: Identifiable {
    let url: URL
    var id: URL { url }
}
