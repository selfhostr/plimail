import PlimailKit
import SwiftUI

/// Where a row sits in its conversation's frame.
enum FramePart: Equatable {
    case head, middle, last

    var topRounded: Bool { self == .head }
    var bottomRounded: Bool { self == .last }
}

/// The silhouette of one row of a frame: square where it joins the next row, rounded at the frame's corners.
private struct FrameShape: Shape {
    let part: FramePart
    static let radius: CGFloat = 12

    func path(in rect: CGRect) -> Path {
        UnevenRoundedRectangle(
            topLeadingRadius: part.topRounded ? Self.radius : 0, bottomLeadingRadius: part.bottomRounded ? Self.radius : 0,
            bottomTrailingRadius: part.bottomRounded ? Self.radius : 0, topTrailingRadius: part.topRounded ? Self.radius : 0
        ).path(in: rect)
    }
}

/// The frame's border as drawn by one of its rows: the sides, plus the top and its corners on the header and the
/// bottom and its corners on the last row. Open at the joins, so that the rows read as one box.
private struct FrameOutline: Shape {
    let part: FramePart

    func path(in rect: CGRect) -> Path {
        let r = FrameShape.radius
        var path = Path()
        let top = part.topRounded
        let bottom = part.bottomRounded
        // Left side, from the bottom (or where the bottom's corner ends) to the top.
        path.move(to: CGPoint(x: rect.minX, y: rect.maxY - (bottom ? r : 0)))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + (top ? r : 0)))
        if top {
            path.addArc(
                center: CGPoint(x: rect.minX + r, y: rect.minY + r), radius: r, startAngle: .degrees(180),
                endAngle: .degrees(270), clockwise: false)
            path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
            path.addArc(
                center: CGPoint(x: rect.maxX - r, y: rect.minY + r), radius: r, startAngle: .degrees(270),
                endAngle: .degrees(360), clockwise: false)
        } else {
            path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        }
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - (bottom ? r : 0)))
        if bottom {
            path.addArc(
                center: CGPoint(x: rect.maxX - r, y: rect.maxY - r), radius: r, startAngle: .degrees(0),
                endAngle: .degrees(90), clockwise: false)
            path.addLine(to: CGPoint(x: rect.minX + r, y: rect.maxY))
            path.addArc(
                center: CGPoint(x: rect.minX + r, y: rect.maxY - r), radius: r, startAngle: .degrees(90),
                endAngle: .degrees(180), clockwise: false)
        }
        return path
    }
}

/// The header of a conversation's frame: the subject, how many mails, and the menu that acts on the whole
/// conversation. Selecting, a tap on it picks or drops every mail of the folder.
struct ConversationHeader: View {
    let frame: ConversationFrame
    /// Every mail of the folder is selected (the check in front of the subject).
    var allChosen = false
    var selecting = false
    var onTap: () -> Void
    var menu: () -> [MenuSection]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: 10) {
            ZStack {
                if allChosen {
                    Circle().fill(Color.primaryFill).frame(width: 28, height: 28)
                    Image(systemName: "checkmark").font(.system(size: 13, weight: .bold)).foregroundStyle(Color.onPrimary)
                } else {
                    Image(systemName: "bubble.left.and.bubble.right").plimailFont(15).foregroundStyle(Color.info)
                }
            }
            .frame(width: 28, height: 28)
            .accessibilityHidden(true)
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 2) { title; count }
            } else {
                title
                count
            }
            Spacer(minLength: 0)
            if !selecting {
                ThemedMenu(sections: menu) {
                    Image(systemName: "ellipsis").plimailFont(17).foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(String(localized: "Actions sur la conversation"))
                .accessibilityIdentifier("conversationMenu")
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, selecting ? 12 : 0)
        .padding(.vertical, typeSize.isAccessibilitySize ? 8 : 0)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
        .onTapGesture(perform: onTap)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isHeader)
    }

    private var title: some View {
        Text(frame.subject.isEmpty ? String(localized: "(sans objet)") : frame.subject)
            .plimailFont(15, weight: frame.unread > 0 ? .semibold : .medium)
            .foregroundStyle(Color.ink)
            .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
            .multilineTextAlignment(.leading)
            .accessibilityIdentifier("conversationSubject")
    }

    private var count: some View {
        Text(String(localized: "\(frame.count) mails"))
            .plimailFont(13)
            .foregroundStyle(Color.ink2)
            .lineLimit(1)
            .fixedSize()
            .accessibilityIdentifier("conversationCount")
    }
}

/// One mail of a frame: compact, with its own gestures. The user's own reply shows as "Moi" with "Envoyé".
struct ConversationMemberRow: View {
    let message: MessageSummary
    /// The sender's name, or the user's "Moi" for their own reply.
    let name: String
    let part: FramePart
    var chosen = false
    var client: PlimailClient?
    var labels: [MailLabel] = []
    /// Whose decoration the avatar wears (nil: none).
    var decorationAddress: String?
    var onAvatarTap: (() -> Void)?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.timeFormat) private var timeFormat

    private var lines: Int { typeSize.isAccessibilitySize ? 3 : 1 }
    private var weight: Font.Weight { message.isRead ? .regular : .semibold }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            SenderAvatar(
                initial: name.first.map { String($0).uppercased() } ?? message.senderInitial, background: Color.selected,
                domain: message.isContext ? nil : message.faviconDomain, client: client, chosen: chosen,
                address: decorationAddress
            )
            .scaleEffect(0.8)
            .frame(width: 32, height: 32)
            .contentShape(Circle())
            .onTapGesture { if !message.isContext { onAvatarTap?() } }
            .overlay(alignment: .leading) {
                if !message.isRead, !chosen {
                    Circle().fill(Color.info).frame(width: 8, height: 8).offset(x: -9, y: -2)
                        .accessibilityLabel("Non lu")
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(name)
                        .plimailFont(14, weight: weight)
                        .foregroundStyle(Color.ink)
                        .lineLimit(lines)
                        .truncationMode(.tail)
                    if message.isContext {
                        Text("Envoyé")
                            .plimailFont(11, weight: .medium)
                            .foregroundStyle(Color.ink2)
                            .lineLimit(1)
                            .fixedSize()
                            .padding(.horizontal, 6)
                            .frame(minHeight: 18)
                            .background(Color.canvas, in: Capsule())
                            .accessibilityIdentifier("sentMark")
                    }
                    Spacer(minLength: 0)
                    HStack(spacing: 5) {
                        if message.isStarred {
                            Image(systemName: "star.fill").plimailFont(11).foregroundStyle(Color.ink2)
                                .accessibilityLabel("Avec étoile")
                        }
                        if message.hasAttachments {
                            Image(systemName: "paperclip").plimailFont(12).foregroundStyle(Color.ink2)
                                .accessibilityLabel("Pièce jointe")
                        }
                        if let date = message.date {
                            Text(date.listLabel(timeFormat)).plimailFont(12).foregroundStyle(Color.ink2).lineLimit(1)
                        }
                    }
                    .fixedSize()
                    .layoutPriority(2)
                }
                if let snippet = message.snippet, !snippet.isEmpty {
                    Text(snippet)
                        .plimailFont(13, weight: message.isRead ? .regular : .medium)
                        .foregroundStyle(message.isRead ? Color.ink2 : Color.inkBody)
                        .lineLimit(lines)
                }
                LabelChips(labels: labels).padding(.top, labels.isEmpty ? 0 : 2)
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 12)
        .padding(.vertical, 8)
        .frame(minHeight: 52, alignment: .top)
        .background(chosen ? Color.selected : Color.clear)
        .accessibilityElement(children: .combine)
    }
}

/// « Voir les N autres »: what a long conversation keeps behind one row.
struct ConversationMoreRow: View {
    let hidden: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(String(localized: "Voir les \(hidden) autres"))
                    .plimailFont(14, weight: .medium)
                    .foregroundStyle(Color.info)
                    .multilineTextAlignment(.leading)
                Image(systemName: "chevron.down").plimailFont(11, weight: .semibold).foregroundStyle(Color.info)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("conversationMore")
    }
}

extension View {
    /// A row of a conversation's frame in the list: the fill, the border and the inset, with room around the frame.
    func inFrame(_ part: FramePart, divider: Bool = true) -> some View {
        self
            .background(Color.surface2, in: FrameShape(part: part))
            .overlay(alignment: .bottom) {
                if divider, part != .last {
                    Rectangle().fill(Color.line).frame(height: 1).padding(.leading, 54).padding(.trailing, 1)
                }
            }
            .overlay { FrameOutline(part: part).stroke(Color.line, lineWidth: 1) }
            .padding(.horizontal, 12)
            .padding(.top, part == .head ? 8 : 0)
            .padding(.bottom, part == .last ? 10 : 0)
            .background(Color.canvas)
    }
}
