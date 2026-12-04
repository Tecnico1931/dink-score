import DinkBridgeCore
import Observation
import SwiftUI
import UIKit

struct ShareRequest: Identifiable {
    let id = UUID()
    let fileURL: URL
}

@Observable
@MainActor
final class WebViewModel {
    let baseURL: URL
    var pendingURL: URL?
    var isInitialLoading = true
    var loadError: String?
    var themeColor: Color
    var isDark: Bool
    var keepAwake = false {
        didSet {
            UIApplication.shared.isIdleTimerDisabled = keepAwake
        }
    }
    var shareRequest: ShareRequest?
    var reloadToken = 0

    init(baseURLString: String? = Bundle.main.object(forInfoDictionaryKey: "DinkBaseURL") as? String) {
        self.baseURL = AppRouting.resolveLaunchURL(baseURLString: baseURLString)
        let dark = UITraitCollection.current.userInterfaceStyle == .dark
        self.isDark = dark
        self.themeColor = Self.defaultBackgroundColor(isDark: dark)
    }

    func handleIncomingURL(_ incoming: URL) {
        guard let target = AppRouting.resolveDeepLink(incoming, baseURL: baseURL) else { return }
        loadError = nil
        pendingURL = target
    }

    func updateTheme(hex: String, isDark: Bool) {
        self.isDark = isDark
        if let rgb = RGBColor.parse(hex: hex) {
            self.themeColor = Color(red: rgb.red, green: rgb.green, blue: rgb.blue)
        } else {
            self.themeColor = Self.defaultBackgroundColor(isDark: isDark)
        }
    }

    func presentShare(data: Data, filename: String) {
        let dir = FileManager.default.temporaryDirectory
        let url = dir.appendingPathComponent(filename)
        do {
            try data.write(to: url, options: .atomic)
            shareRequest = ShareRequest(fileURL: url)
        } catch {
            // Silently ignore write failures; the web UI remains responsive.
        }
    }

    func reload() {
        loadError = nil
        isInitialLoading = true
        reloadToken += 1
    }

    private static func defaultBackgroundColor(isDark: Bool) -> Color {
        isDark
            ? Color(red: 10.0 / 255.0, green: 15.0 / 255.0, blue: 23.0 / 255.0)
            : Color(red: 242.0 / 255.0, green: 244.0 / 255.0, blue: 247.0 / 255.0)
    }
}
