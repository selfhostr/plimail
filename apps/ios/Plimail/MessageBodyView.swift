import PlimailKit
import SwiftUI
import WebKit

/// The page a message body is shown in. The HTML is already sanitized by the server (spec mail.getBody); the page
/// adds a Content-Security-Policy that allows nothing but inline styles, `data:` images and the image proxy on
/// the body's own scheme, and the web view runs without JavaScript. Same rules as the Android reader.
enum BodyDocument {
    /// The body's origin: the proxy URLs the server writes (`/api/mail/messages/<id>/image?u=...`) resolve here,
    /// and `BodyResources` answers them with the app's client. Nothing else loads.
    static let scheme = "plimail-body"
    static let baseURL = URL(string: "\(scheme)://message/")!

    static let csp =
        "default-src 'none'; img-src \(scheme): data:; style-src 'unsafe-inline'; font-src data:; "
        + "form-action 'none'; base-uri 'none'"

    struct Palette {
        let text: String
        let link: String
        let quote: String
        let background: String

        static let dark = Palette(
            text: ColorToken.inkBody.dark, link: ColorToken.info.dark, quote: ColorToken.lineStrong.dark,
            background: ColorToken.canvas.dark)
        static let light = Palette(
            text: ColorToken.inkBody.light, link: ColorToken.info.light, quote: ColorToken.lineStrong.light,
            background: "#ffffff")
    }

    /// `dark` is the app's theme; an email that declares itself light only is drawn light, in its own card.
    static func html(_ body: MessageBody, dark: Bool) -> String {
        let useDark = dark && !body.lightOnly
        let palette = useDark ? Palette.dark : Palette.light
        let background = dark && body.lightOnly ? palette.background : "transparent"
        let darkCss = useDark ? body.darkCss.flatMap { $0.range(of: "</style", options: .caseInsensitive) == nil ? $0 : nil } : nil
        let content: String
        if let html = body.html {
            content = html
        } else if let text = body.text {
            content = "<div class=\"plimail-text\">\(escape(text))</div>"
        } else {
            content = ""
        }
        let scheme = useDark ? "dark" : "light"
        var page = "<!doctype html><html><head><meta charset=\"utf-8\">"
        page += "<meta http-equiv=\"Content-Security-Policy\" content=\"\(csp)\">"
        page += "<meta name=\"referrer\" content=\"no-referrer\">"
        page += "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        page += "<meta name=\"color-scheme\" content=\"\(scheme)\">"
        page += "<style>html{color-scheme:\(scheme);background:\(background);-webkit-text-size-adjust:100%}"
        page += "body{margin:0;padding:\(background == "transparent" ? "0" : "12px");color:\(palette.text);"
        page += "font:16px/1.55 -apple-system,system-ui,sans-serif;overflow-wrap:anywhere}"
        page += "img{max-width:100%;height:auto}table{max-width:100%}a{color:\(palette.link)}"
        page += "blockquote{margin:0 0 0 4px;padding-left:12px;border-left:2px solid \(palette.quote)}"
        page += "pre,.plimail-text{white-space:pre-wrap}</style>"
        if let darkCss { page += "<style>\(darkCss)</style>" }
        page += "</head><body>\(content)</body></html>"
        return page
    }

    static func escape(_ text: String) -> String {
        var out = ""
        out.reserveCapacity(text.count)
        for character in text {
            switch character {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            case "\"": out += "&quot;"
            case "'": out += "&#39;"
            default: out.append(character)
            }
        }
        return out
    }

    /// The `u` (and `w`) of an image proxy URL of `messageId` on the body's scheme; nil for anything else.
    static func imageReference(in url: URL, messageId: String) -> (reference: String, width: String?)? {
        guard url.scheme == scheme, url.host() == baseURL.host(),
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        let segments = url.pathComponents.filter { $0 != "/" }
        guard segments.count == 5, segments[0] == "api", segments[1] == "mail", segments[2] == "messages",
            segments[3].caseInsensitiveCompare(messageId) == .orderedSame, segments[4] == "image",
            let reference = components.queryItems?.first(where: { $0.name == "u" })?.value, !reference.isEmpty
        else { return nil }
        return (reference, components.queryItems?.first { $0.name == "w" }?.value)
    }

    /// The image type from its first bytes; WebKit refuses an image served without one.
    static func imageType(_ data: Data) -> String {
        let bytes = [UInt8](data.prefix(12))
        if bytes.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
        if bytes.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if bytes.starts(with: [0x47, 0x49, 0x46, 0x38]) { return "image/gif" }
        if bytes.count >= 12, bytes[0..<4] == [0x52, 0x49, 0x46, 0x46], bytes[8..<12] == [0x57, 0x45, 0x42, 0x50] {
            return "image/webp"
        }
        return "application/octet-stream"
    }
}

/// The body in a WKWebView as tall as its content, inside the reading screen's scroll view.
struct MessageBodyView: UIViewRepresentable {
    let messageId: String
    let content: MessageBody
    let client: PlimailClient?
    @Binding var height: CGFloat
    /// A `mailto:` link: the composer, not another app.
    var onMailto: (URL) -> Void = { _ in }

    func makeCoordinator() -> BodyCoordinator { BodyCoordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.setURLSchemeHandler(context.coordinator, forURLScheme: BodyDocument.scheme)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.bounces = false
        view.navigationDelegate = context.coordinator
        view.accessibilityIdentifier = "messageBody"
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.messageId = messageId
        coordinator.client = client
        coordinator.onMailto = onMailto
        coordinator.openURL = context.environment.openURL
        let binding = $height
        coordinator.onHeight = { binding.wrappedValue = $0 }
        let html = BodyDocument.html(content, dark: context.environment.colorScheme == .dark)
        if coordinator.loadedHTML != html {
            coordinator.loadedHTML = html
            view.loadHTMLString(html, baseURL: BodyDocument.baseURL)
        }
    }
}

/// The web view's delegate and the only source of its images (see `BodyDocument.baseURL`).
@MainActor
final class BodyCoordinator: NSObject, WKNavigationDelegate, WKURLSchemeHandler {
    var messageId = ""
    var client: PlimailClient?
    var loadedHTML: String?
    var onMailto: (URL) -> Void = { _ in }
    var onHeight: (CGFloat) -> Void = { _ in }
    var openURL: OpenURLAction?
    /// The image requests WebKit has not stopped: answering a stopped one raises an exception.
    private var running: Set<ObjectIdentifier> = []

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async
        -> WKNavigationActionPolicy
    {
        guard let url = navigationAction.request.url else { return .cancel }
        if navigationAction.navigationType == .other, url.scheme == BodyDocument.scheme || url.scheme == "about" {
            return .allow
        }
        if navigationAction.navigationType == .linkActivated {
            switch url.scheme?.lowercased() {
            case "mailto": onMailto(url)
            case "http", "https", "tel": openURL?(url)
            default: break
            }
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // The layout can settle after the load: measure again a little later.
        Task {
            for delay in [0, 150, 500, 1500] {
                try? await Task.sleep(for: .milliseconds(delay))
                await measure(webView)
            }
        }
    }

    /// The height of the document: what the page reports, else the scroll view's content.
    private func measure(_ webView: WKWebView) async {
        var height = webView.scrollView.contentSize.height
        if let value = try? await webView.evaluateJavaScript(
            "document.documentElement.scrollHeight", in: nil, contentWorld: .defaultClient),
            let reported = (value as? NSNumber)?.doubleValue
        {
            height = max(height, reported)
        }
        guard height > 1 else { return }
        onHeight(ceil(height))
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask as AnyObject)
        guard let url = urlSchemeTask.request.url, let client,
            let image = BodyDocument.imageReference(in: url, messageId: messageId)
        else {
            urlSchemeTask.didFailWithError(URLError(.unsupportedURL))
            return
        }
        running.insert(key)
        let messageId = self.messageId
        Task {
            let data = try? await client.proxiedImage(messageId: messageId, reference: image.reference, width: image.width)
            guard running.remove(key) != nil else { return }
            guard let data else {
                urlSchemeTask.didFailWithError(URLError(.resourceUnavailable))
                return
            }
            urlSchemeTask.didReceive(
                URLResponse(
                    url: url, mimeType: BodyDocument.imageType(data), expectedContentLength: data.count,
                    textEncodingName: nil))
            urlSchemeTask.didReceive(data)
            urlSchemeTask.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        running.remove(ObjectIdentifier(urlSchemeTask as AnyObject))
    }
}

#Preview("Corps") {
    BodyPreview()
}

private struct BodyPreview: View {
    @State private var height: CGFloat = 1

    var body: some View {
        ScrollView {
            MessageBodyView(messageId: "m", content: SampleData.preview.body, client: nil, height: $height)
                .frame(height: height)
                .padding(16)
        }
        .background(Color.canvas)
    }
}
