import PlimailKit
import SwiftUI

// The pieces of a posts channel's screens (the list, the open post). The decisions (names, marks, grouping, rights) are
// in PlimailKit (ChatPosts.swift, ChatDelete.swift); the composer and the message rows are ChatThreadView's own.

/// Where the Messagerie stack goes: a conversation (a posts channel opens on its list), or one of its posts.
enum ChatRoute: Hashable {
    case conversation(String)
    case post(String, String)
}

/// The mark before a post's name: a dot for a webhook's state (or a coloured circle the title began with), or the emoji.
/// Hidden from VoiceOver: the row's spoken label says the state in words.
struct PostMarkView: View {
    let mark: ChatPostMark

    static func color(_ status: ChatPostStatus) -> Color {
        switch status {
        case .ok: Color(uiColor: .systemGreen)
        case .warn: Color(uiColor: .systemOrange)
        case .bad: Color(uiColor: .systemRed)
        }
    }

    var body: some View {
        Group {
            switch mark {
            case .dot(let status, _):
                Circle().fill(Self.color(status)).frame(width: 10, height: 10)
            case .emoji(let emoji):
                Text(emoji).plimailFont(15)
            }
        }
        .accessibilityHidden(true)
    }
}

/// One row of the list: the name on one line (with its mark when it has one), the grey preview on one line, the replies
/// and the time at the right.
struct PostRowView: View {
    let post: ChatPostSummary
    let time: String
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        let split = post.mark
        // At the largest text sizes the time and the replies go under the name: a side column would squeeze it.
        let layout: AnyLayout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
        layout {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if !post.deleted, let mark = split.mark { PostMarkView(mark: mark) }
                    Text(post.deleted ? ChatPostWords.deleted : split.title)
                        .plimailFont(16, weight: .semibold)
                        .foregroundStyle(post.deleted ? Color.ink3 : Color.ink)
                        .italic(post.deleted)
                        .lineLimit(1)
                }
                if !post.previewLine.isEmpty {
                    Text(post.previewLine).plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                }
            }
            if !textSize.isAccessibilitySize { Spacer(minLength: 8) }
            VStack(alignment: textSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
                Text(time).plimailFont(12).foregroundStyle(Color.ink3).lineLimit(1)
                if post.replyCount > 0 {
                    HStack(spacing: 3) {
                        Image(systemName: "arrowshape.turn.up.left").accessibilityHidden(true)
                        Text("\(post.replyCount)")
                    }
                    .plimailFont(12, weight: .medium)
                    .foregroundStyle(Color.ink2)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(post.spoken(time: time))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("post-\(post.id)")
    }
}

/// A day of the list: « Aujourd'hui », « Hier », then the date, at the left like the rows.
struct PostDayHeader: View {
    let date: Date

    var body: some View {
        Text(label)
            .plimailFont(12, weight: .medium)
            .foregroundStyle(Color.ink3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 2)
            .accessibilityAddTraits(.isHeader)
    }

    private var label: String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return String(localized: "Aujourd'hui") }
        if calendar.isDateInYesterday(date) { return String(localized: "Hier") }
        return date.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst
    }
}

/// The head of the open post: its mark, its name (the server's heading) and the state in words for a webhook's post.
struct PostHeadingView: View {
    let detail: ChatPostDetail

    var body: some View {
        let split = ChatPostMark.split(name: detail.title, status: detail.status)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if let mark = split.mark { PostMarkView(mark: mark) }
                Text(split.title)
                    .plimailFont(22, weight: .bold)
                    .foregroundStyle(Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            if let status = detail.status {
                Text(status.words).plimailFont(13, weight: .medium).foregroundStyle(PostMarkView.color(status))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 4)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("postHeading")
    }
}

// MARK: Markdown

/// The Markdown of a post or a reply, drawn from PlimailKit's tree (`ChatMarkdown`, the web's subset): one view per block,
/// the inline runs of a paragraph as one `AttributedString` so that it wraps as a whole. Raw HTML is text; a link only opens
/// when it is http, https or mailto. The bubble keeps its long press (reactions, « Copier le texte »): no text selection here.
struct PostMarkdownView: View {
    let blocks: [MarkdownBlock]
    @Environment(\.openURL) private var openURL
    /// A link whose text shows another address: where it really goes, until the user has read it.
    @State private var asking: URL?

    init(text: String) { blocks = ChatMarkdown.blocks(text) }

    private static func opens(_ url: URL) -> Bool { ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") }

    var body: some View {
        MarkdownBlocksView(blocks: blocks, depth: 0)
            .environment(
                \.openURL,
                OpenURLAction { url in
                    if let real = MarkdownLink.asked(url) {
                        if Self.opens(real) { asking = real }
                        return .handled
                    }
                    return Self.opens(url) ? .systemAction : .discarded
                })
            .themedConfirmation(
                String(localized: "Ce lien mène à une autre adresse que celle affichée"),
                isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), message: asking?.absoluteString
            ) {
                guard let real = asking else { return [] }
                return [MenuAction(title: String(localized: "Ouvrir quand même"), symbol: "safari", identifier: "openOtherPlace") { openURL(real) }]
            }
    }
}

private struct MarkdownBlocksView: View {
    let blocks: [MarkdownBlock]
    let depth: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                MarkdownBlockView(block: block, depth: depth)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct MarkdownBlockView: View {
    let block: MarkdownBlock
    let depth: Int

    /// The paragraph's runs as one text; a link is underlined as well as tinted (never the colour alone).
    private static func styled(_ inlines: [MarkdownInline]) -> AttributedString {
        var text = ChatMarkdown.attributed(inlines)
        for run in text.runs where run.link != nil { text[run.range].underlineStyle = .single }
        return text
    }

    private static func headingSize(_ level: Int) -> CGFloat { [22, 20, 18, 17, 16, 16][min(max(level, 1), 6) - 1] }

    private static func headingLevel(_ level: Int) -> AccessibilityHeadingLevel {
        switch level {
        case 1: .h1
        case 2: .h2
        case 3: .h3
        case 4: .h4
        case 5: .h5
        default: .h6
        }
    }

    var body: some View {
        switch block {
        case .paragraph(let inlines):
            Text(Self.styled(inlines))
                .plimailFont(16)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .heading(let level, let inlines):
            Text(Self.styled(inlines))
                .plimailFont(Self.headingSize(level), weight: .bold)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
                .accessibilityHeading(Self.headingLevel(level))
        case .code(let text, _):
            // A long line scrolls sideways inside its own block, as the web's `pre`.
            ScrollView(.horizontal) {
                Text(text)
                    .font(.system(.footnote, design: .monospaced))
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(10)
            }
            .background(Color.ink.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityLabel(Text(text))
        case .quote(let children):
            HStack(alignment: .top, spacing: 8) {
                RoundedRectangle(cornerRadius: 1.5).fill(Color.ink3).frame(width: 3)
                MarkdownBlocksView(blocks: children, depth: depth + 1)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .list(let ordered, let items):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(ordered ? "\(index + 1)." : (depth.isMultiple(of: 2) ? "•" : "◦"))
                            .plimailFont(16)
                            .frame(minWidth: 18, alignment: .trailing)
                            .accessibilityHidden(!ordered)
                        MarkdownBlocksView(blocks: item, depth: depth + 1)
                    }
                }
            }
            .accessibilityElement(children: .contain)
        case .rule:
            Rectangle().fill(Color.lineStrong).frame(height: 1).padding(.vertical, 4)
        }
    }
}
