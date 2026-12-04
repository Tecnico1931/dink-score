import SwiftUI
import UIKit

@main
struct DinkScoreApp: App {
    @State private var model = WebViewModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .onOpenURL { url in
                    model.handleIncomingURL(url)
                }
                .onChange(of: scenePhase, initial: true) { _, phase in
                    UIApplication.shared.isIdleTimerDisabled = (phase == .active && model.keepAwake)
                }
        }
    }
}
