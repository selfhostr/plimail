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
