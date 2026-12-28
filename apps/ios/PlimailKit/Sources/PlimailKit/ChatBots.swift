public import Foundation

// Bots of the team chat (specs/api/chat-bots.md): programs the organisation runs, that take commands in its bot channel
// and may play sound in a voice room. The app only reads them: creating or changing a bot is the web's.

public struct ChatBotCommand: Codable, Equatable, Sendable, Identifiable {
    /// Without the prefix, lower case.
    public var name: String
    public var description: String
    /// What follows the name, for the help (`<link or search>`).
    public var usage: String?

    public var id: String { name }

    public init(name: String, description: String = "", usage: String? = nil) {
        self.name = name
        self.description = description
        self.usage = usage
    }

    private enum CodingKeys: String, CodingKey { case name, description, usage }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
        usage = try c.decodeIfPresent(String.self, forKey: .usage)
    }
}

public struct ChatBot: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    /// One or two characters that start every command.
    public var prefix: String
    public var commands: [ChatBotCommand]
    /// The bot spoke to the server in the last minute.
    public var online: Bool
    public var enabled: Bool

    public init(
        id: String, name: String, prefix: String, commands: [ChatBotCommand] = [], online: Bool = false,
        enabled: Bool = true
    ) {
        self.id = id
        self.name = name
        self.prefix = prefix
        self.commands = commands
        self.online = online
        self.enabled = enabled
    }

    private enum CodingKeys: String, CodingKey { case id, name, prefix, commands, online, enabled }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        prefix = try c.decode(String.self, forKey: .prefix)
        commands = (try c.decodeIfPresent([Lossy<ChatBotCommand>].self, forKey: .commands) ?? []).compactMap(\.value)
        online = try c.decodeIfPresent(Bool.self, forKey: .online) ?? false
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
    }
}

/// `chat.bots`: the bots by name, and the bot channel (nil: none yet, or the caller is not in it).
public struct ChatBotList: Equatable, Sendable {
    public var bots: [ChatBot]
    public var channelId: String?

    public init(bots: [ChatBot] = [], channelId: String? = nil) {
        self.bots = bots
        self.channelId = channelId
    }
}

/// What a bot shows on its tile of a voice room: the track it plays, and a page to open.
public struct ChatBotStatus: Codable, Equatable, Sendable {
    public var text: String
    public var url: String?

    public init(text: String, url: String? = nil) {
        self.text = text
        self.url = url
    }

    private enum CodingKeys: String, CodingKey { case text, url }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = try c.decode(String.self, forKey: .text)
        url = try c.decodeIfPresent(String.self, forKey: .url)
    }

    /// The link to open: `https` only, whatever else the server sent is not offered.
    public var link: URL? {
        guard let url, url.lowercased().hasPrefix("https://"), let parsed = URL(string: url), parsed.host?.isEmpty == false
        else { return nil }
        return parsed
    }
}

/// A command of a bot found in a text.
public struct ChatBotMatch: Equatable, Sendable {
    public var bot: ChatBot
    public var command: ChatBotCommand
}

/// One line of the completion: what is typed to run the command, and what it does.
public struct ChatBotSuggestion: Equatable, Sendable, Identifiable {
    public var bot: ChatBot
    public var command: ChatBotCommand

    /// `!play`.
    public var token: String { bot.prefix + command.name }
    /// What goes in the field when it is chosen: the command and a space.
    public var insertion: String { token + " " }
    /// `!play <link or search>`.
    public var title: String { command.usage.map { "\(token) \($0)" } ?? token }
    public var id: String { "\(bot.id):\(command.name)" }
}

public enum ChatBotRules {
    /// The most lines of the completion.
    public static let suggestionLimit = 8

    /// The command a text starts with, when it is one of an enabled bot (`!play https://...`): the first word is the
    /// prefix then the name of a known command, in any case. A word that only looks like one is not a command.
    public static func command(in text: String, bots: [ChatBot]) -> ChatBotMatch? {
        guard let word = firstWord(of: text) else { return nil }
        let lowered = word.lowercased()
        var best: ChatBotMatch?
        for bot in bots where bot.enabled && !bot.prefix.isEmpty && lowered.hasPrefix(bot.prefix) {
            let name = String(lowered.dropFirst(bot.prefix.count))
            guard !name.isEmpty, let command = bot.commands.first(where: { $0.name == name }) else { continue }
            // The longest prefix wins when one is the start of another (`-` and `--`).
            if best == nil || bot.prefix.count > best!.bot.prefix.count { best = ChatBotMatch(bot: bot, command: command) }
        }
        return best
    }

    /// The completion of a text that is only the start of a first word: the prefix of a bot, then letters of a command.
    /// Nothing once a space is typed, or for a text that does not start with a prefix.
    public static func suggestions(for text: String, bots: [ChatBot]) -> [ChatBotSuggestion] {
        let start = text.drop { $0 == " " }
        guard !start.isEmpty, !start.contains(where: \.isWhitespace) else { return [] }
        let typed = start.lowercased()
        var found: [ChatBotSuggestion] = []
        for bot in bots where bot.enabled && !bot.prefix.isEmpty {
            let rest: String
            if typed.hasPrefix(bot.prefix) {
                rest = String(typed.dropFirst(bot.prefix.count))
            } else if bot.prefix.hasPrefix(typed) {
                rest = ""
            } else {
                continue
            }
            for command in bot.commands where command.name.hasPrefix(rest) {
                found.append(ChatBotSuggestion(bot: bot, command: command))
            }
        }
        // A command typed in full and nothing else to say about it needs no list.
        if found.count == 1, found[0].token == typed { return [] }
        return Array(found.prefix(suggestionLimit))
    }

    /// The first word of a text, without leading blanks; nil for an empty text.
    private static func firstWord(of text: String) -> String? {
        let trimmed = text.drop { $0.isWhitespace }
        guard !trimmed.isEmpty else { return nil }
        return String(trimmed.prefix { !$0.isWhitespace })
    }
}
