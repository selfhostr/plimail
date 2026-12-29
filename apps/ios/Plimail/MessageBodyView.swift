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
    /// `server`: the proxy URLs the server writes with its own address (`https://host/api/mail/...`) are
    /// brought onto the body's scheme, so that the app's client, with its credential, is what loads them.
    static func html(_ body: MessageBody, dark: Bool, server: URL? = nil) -> String {
        // A recolored email is laid out as sent (light, hidden) and darkened by `BodyDarkening` once it is.
        let recolor = BodyDarkening.applies(body, dark: dark)
        let useDark = dark && !body.lightOnly && !recolor
        let palette = useDark ? Palette.dark : Palette.light
        let background = dark && body.lightOnly && !recolor ? palette.background : "transparent"
        let darkCss = useDark ? BodyDarkening.usableDarkCss(body).map(WindowHeightUnits.fixed(inCSS:)) : nil
        let content: String
        if let html = body.html {
            content = WindowHeightUnits.fixed(inHTML: server.map { fromServer(html, server: $0) } ?? html)
        } else if let text = body.text {
            content = "<div class=\"plimail-text\">\(escape(text))</div>"
        } else {
            content = ""
        }
        let scheme = useDark ? "dark" : "light"
        var page = "<!doctype html><html><head><meta charset=\"utf-8\">"
        page += "<meta http-equiv=\"Content-Security-Policy\" content=\"\(csp)\">"
        page += "<meta name=\"referrer\" content=\"no-referrer\">"
        page += "<meta name=\"viewport\" content=\"\(viewport(width: nil, scale: 1))\">"
        page += "<meta name=\"color-scheme\" content=\"\(scheme)\">"
        page += "<style id=\"pl-light\">html{color-scheme:\(scheme);background:\(background);-webkit-text-size-adjust:100%}"
        page += "body{margin:0;padding:\(background == "transparent" ? "0" : "12px");color:\(palette.text);"
        page += "font:16px/1.55 -apple-system,system-ui,sans-serif;overflow-wrap:anywhere}"
        // The web view is as tall as the page: a page as tall as the web view (`height:100%`) and its margins would never end.
        // Positioned, the body is also what an absolute box measures itself by.
        page += "html:root,html:root>body{height:auto!important;min-height:0!important;position:relative!important}"
        page += "img{max-width:100%!important;height:auto!important}table{max-width:100%!important}a{color:\(palette.link)}"
        page += "blockquote{margin:0 0 0 4px;padding-left:12px;border-left:2px solid \(palette.quote)}"
        page += "pre,.plimail-text{white-space:pre-wrap}</style>"
        if let darkCss { page += "<style>\(darkCss)</style>" }
        if recolor { page += BodyDarkening.styles(Palette.dark) }
        page += "</head><body>\(content)</body></html>"
        return page
    }

    /// The viewport of the page: the width of the screen at first; once a wider email is measured, its own
    /// width at the scale that fits it (`scale` is also the smallest, so that it can always be zoomed back
    /// out to the full email), and pinch zoom up to 5x.
    static func viewport(width: Int?, scale: Double) -> String {
        let scale = String(format: "%.4f", scale)
        return "width=\(width.map(String.init) ?? "device-width"), initial-scale=\(scale), minimum-scale=\(scale), "
            + "maximum-scale=5, user-scalable=yes"
    }

    /// `https://host/api/mail/messages/…` → `plimail-body://message/api/mail/messages/…`.
    static func fromServer(_ html: String, server: URL) -> String {
        var origin = server.absoluteString
        while origin.hasSuffix("/") { origin.removeLast() }
        return html.replacingOccurrences(
            of: "\(origin)/api/mail/messages/", with: "\(scheme)://message/api/mail/messages/",
            options: .caseInsensitive)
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

    /// The query (`u`, `w`, the signature `s`...) of an image proxy URL of `messageId` on the body's scheme, as
    /// the server wrote it; nil for anything else.
    static func imageQuery(in url: URL, messageId: String) -> [URLQueryItem]? {
        guard url.scheme == scheme, url.host() == baseURL.host(),
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { return nil }
        let segments = url.pathComponents.filter { $0 != "/" }
        guard segments.count == 5, segments[0] == "api", segments[1] == "mail", segments[2] == "messages",
            segments[3].caseInsensitiveCompare(messageId) == .orderedSame, segments[4] == "image",
            items.contains(where: { $0.name == "u" && !($0.value ?? "").isEmpty })
        else { return nil }
        return items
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
        let configuration = BodyWebViews.configuration()
        configuration.setURLSchemeHandler(context.coordinator, forURLScheme: BodyDocument.scheme)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        // The reading screen scrolls vertically. The web view's own scroll view is there for the pinch zoom
        // and to pan a zoomed email sideways; it is as tall as the email, so it never scrolls up or down.
        view.scrollView.isScrollEnabled = true
        view.scrollView.bounces = false
        view.scrollView.alwaysBounceVertical = false
        view.scrollView.isDirectionalLockEnabled = true
        view.scrollView.showsHorizontalScrollIndicator = false
        view.scrollView.showsVerticalScrollIndicator = false
        context.coordinator.watch(view.scrollView)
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
        let dark = context.environment.colorScheme == .dark
        // Called at each change of height too: the page of a long email is not written again for nothing.
        let source = BodyCoordinator.Source(content: content, dark: dark, server: client?.serverURL)
        guard coordinator.source != source else { return }
        coordinator.source = source
        let html = BodyDocument.html(content, dark: dark, server: client?.serverURL)
        coordinator.darkening = BodyDarkening.applies(content, dark: dark) ? BodyDarkening.script(.dark) : nil
        if coordinator.loadedHTML != html {
            coordinator.loadedHTML = html
            coordinator.fitted = false
            view.loadHTMLString(html, baseURL: BodyDocument.baseURL)
        }
    }
}

/// What the body web views share: one data store that keeps nothing on disk, and a web view made once the mail is
/// on screen, so that the first message opened does not wait for WebKit to start its processes.
@MainActor
enum BodyWebViews {
    private static let dataStore = WKWebsiteDataStore.nonPersistent()
    private static var warm: WKWebView?

    static func configuration() -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = dataStore
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        return configuration
    }

    static func warmUp() {
        guard warm == nil else { return }
        let view = WKWebView(frame: .zero, configuration: configuration())
        view.loadHTMLString("<!doctype html><html><body></body></html>", baseURL: nil)
        warm = view
    }
}

/// The web view's delegate and the only source of its images (see `BodyDocument.baseURL`).
@MainActor
final class BodyCoordinator: NSObject, WKNavigationDelegate, WKURLSchemeHandler {
    /// What the page was written from.
    struct Source: Equatable {
        let content: MessageBody
        let dark: Bool
        let server: URL?
    }

    var source: Source?
    var messageId = ""
    var client: PlimailClient?
    var loadedHTML: String?
    var onMailto: (URL) -> Void = { _ in }
    var onHeight: (CGFloat) -> Void = { _ in }
    var openURL: OpenURLAction?
    /// The script that darkens the email once it is laid out (see `BodyDarkening`), nil when it is not recolored.
    var darkening: String?
    /// The page was wider than the screen and has been set to fit it.
    var fitted = false
    private var sizeObservation: NSKeyValueObservation?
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

    /// Follows the content size: a pinch zoom makes the email taller or shorter, and the reading screen's
    /// scroll view has to give it that room.
    func watch(_ scrollView: UIScrollView) {
        sizeObservation = scrollView.observe(\.contentSize, options: [.new]) { [weak self] scrollView, _ in
            let height = scrollView.contentSize.height
            guard height > 1 else { return }
            Task { @MainActor in self?.onHeight(ceil(height)) }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let darkening = darkening
        // The layout can settle after the load: measure again a little later.
        Task {
            if let darkening {
                do {
                    _ = try await webView.evaluateJavaScript(darkening, in: nil, contentWorld: .defaultClient)
                } catch {
                    // The email stays as sent rather than hidden.
                    _ = try? await webView.evaluateJavaScript(
                        BodyDarkening.reveal, in: nil, contentWorld: .defaultClient)
                }
            }
            for delay in [0, 150, 500, 1500] {
                try? await Task.sleep(for: .milliseconds(delay))
                await measure(webView)
            }
        }
    }

    /// Fits an email wider than the screen (a fixed 640 pt layout) to the screen's width, then reports the
    /// height of the document at the current zoom.
    private func measure(_ webView: WKWebView) async {
        let scrollView = webView.scrollView
        var documentHeight = 0.0
        if let value = try? await webView.evaluateJavaScript(
            "document.documentElement.scrollHeight", in: nil, contentWorld: .defaultClient),
            let reported = (value as? NSNumber)?.doubleValue
        {
            documentHeight = reported
        }
        let screen = webView.bounds.width
        if !fitted, screen > 1, let value = try? await webView.evaluateJavaScript(
            "document.documentElement.scrollWidth", in: nil, contentWorld: .defaultClient),
            let width = (value as? NSNumber)?.doubleValue, width > screen * 1.02
        {
            fitted = true
            let content = BodyDocument.viewport(width: Int(width.rounded(.up)), scale: max(0.1, screen / width))
            _ = try? await webView.evaluateJavaScript(
                "document.querySelector('meta[name=viewport]').setAttribute('content','\(content)')", in: nil,
                contentWorld: .defaultClient)
            return
        }
        let height = max(scrollView.contentSize.height, documentHeight * scrollView.zoomScale)
        guard height > 1 else { return }
        onHeight(ceil(height))
    }

    private var endings: [ContinuousClock.Instant] = []

    /// iOS ended the web view's own process (memory, a long time in the background): the page is blank until it is loaded again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard let loadedHTML else { return }
        // A page that needs more memory than the phone gives is ended each time: tried twice in a minute, not for ever.
        let now = ContinuousClock.now
        endings = endings.filter { now - $0 < .seconds(60) } + [now]
        guard endings.count <= 2 else { return }
        fitted = false
        webView.loadHTMLString(loadedHTML, baseURL: BodyDocument.baseURL)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        Task { _ = try? await webView.evaluateJavaScript(BodyDarkening.reveal, in: nil, contentWorld: .defaultClient) }
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask as AnyObject)
        guard let url = urlSchemeTask.request.url, let client,
            let query = BodyDocument.imageQuery(in: url, messageId: messageId)
        else {
            urlSchemeTask.didFailWithError(URLError(.unsupportedURL))
            return
        }
        running.insert(key)
        let messageId = self.messageId
        Task {
            let data = try? await client.proxiedImage(messageId: messageId, query: query)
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
