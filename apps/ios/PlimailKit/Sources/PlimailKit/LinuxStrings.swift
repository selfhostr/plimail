import Foundation

#if !canImport(Darwin)
    // Foundation on Linux has no String(localized:bundle:) and no String Catalogs: `swift test` there shows the French text
    // of the code, as the source language does. Apple platforms use the real initializer, so none of this is compiled there.
    extension String {
        struct LocalizationValue: ExpressibleByStringInterpolation, Sendable {
            let text: String

            init(stringLiteral value: String) { text = value }

            init(stringInterpolation: StringInterpolation) { text = stringInterpolation.text }

            struct StringInterpolation: StringInterpolationProtocol {
                var text = ""

                init(literalCapacity: Int, interpolationCount: Int) {}

                mutating func appendLiteral(_ literal: String) { text += literal }

                mutating func appendInterpolation<T>(_ value: T) { text += "\(value)" }
            }
        }

        init(localized value: LocalizationValue, bundle: Bundle) { self = value.text }
    }
#endif
