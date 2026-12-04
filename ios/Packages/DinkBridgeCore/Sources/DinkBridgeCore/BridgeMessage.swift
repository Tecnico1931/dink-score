import Foundation

public enum HapticStyle: String, Equatable, Sendable {
    case light
    case medium
    case heavy
    case success
    case warning
    case error
}

public struct RGBColor: Equatable, Sendable {
    public let red: Double
    public let green: Double
    public let blue: Double

    public init(red: Double, green: Double, blue: Double) {
        self.red = red
        self.green = green
        self.blue = blue
    }

    public static func parse(hex: String) -> RGBColor? {
        var raw = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.hasPrefix("#") {
            raw.removeFirst()
        }
        if raw.count == 3 {
            raw = raw.map { "\($0)\($0)" }.joined()
        }
        guard raw.count == 6, let value = UInt32(raw, radix: 16) else {
            return nil
        }
        let r = Double((value >> 16) & 0xFF) / 255.0
        let g = Double((value >> 8) & 0xFF) / 255.0
        let b = Double(value & 0xFF) / 255.0
        return RGBColor(red: r, green: g, blue: b)
    }
}

public enum BridgeMessage: Equatable, Sendable {
    case haptic(HapticStyle)
    case keepAwake(Bool)
    case themeChanged(colorHex: String, isDark: Bool)
    case shareImage(data: Data, filename: String)

    public static func parse(body: Any) -> BridgeMessage? {
        guard let dict = body as? [String: Any],
              let type = dict["type"] as? String else {
            return nil
        }

        switch type {
        case "haptic":
            let rawStyle = (dict["style"] as? String) ?? "light"
            return .haptic(HapticStyle(rawValue: rawStyle) ?? .light)

        case "keepAwake":
            let enabled = (dict["enabled"] as? Bool) ?? false
            return .keepAwake(enabled)

        case "themeChanged":
            guard let color = dict["color"] as? String else { return nil }
            let isDark = (dict["isDark"] as? Bool) ?? false
            return .themeChanged(colorHex: color, isDark: isDark)

        case "shareImage":
            guard let dataURL = dict["dataUrl"] as? String,
                  let data = decodePNGDataURL(dataURL) else {
                return nil
            }
            let rawName = (dict["filename"] as? String) ?? "dink-score-result.png"
            let cleanName = sanitizeFilename(rawName)
            return .shareImage(data: data, filename: cleanName)

        default:
            return nil
        }
    }

    public static func decodePNGDataURL(_ dataURL: String) -> Data? {
        let prefix = "data:image/png;base64,"
        guard dataURL.hasPrefix(prefix) else { return nil }
        let base64 = String(dataURL.dropFirst(prefix.count))
        guard !base64.isEmpty else { return nil }
        return Data(base64Encoded: base64)
    }

    public static func sanitizeFilename(_ raw: String) -> String {
        let base = URL(fileURLWithPath: raw).lastPathComponent
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._-"))
        let cleaned = String(base.unicodeScalars.filter { allowed.contains($0) })
        if cleaned.isEmpty {
            return "dink-score-result.png"
        }
        return cleaned.lowercased().hasSuffix(".png") ? cleaned : cleaned + ".png"
    }
}
