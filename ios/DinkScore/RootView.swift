import SwiftUI

struct RootView: View {
    @Environment(WebViewModel.self) private var model

    var body: some View {
        @Bindable var bindableModel = model

        ZStack {
            model.themeColor
                .ignoresSafeArea()

            DinkWebView(model: model)
                .ignoresSafeArea()

            if model.isInitialLoading && model.loadError == nil {
                VStack(spacing: 12) {
                    ProgressView()
                        .controlSize(.large)
                    Text("Dink Score")
                        .font(.headline)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(model.themeColor.ignoresSafeArea())
            }

            if let error = model.loadError {
                VStack(spacing: 16) {
                    Image(systemName: "wifi.exclamationmark")
                        .font(.system(size: 40, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("Couldn't reach Dink Score")
                        .font(.title3.weight(.semibold))
                    Text(error)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                    Button("Try again") {
                        model.reload()
                    }
                    .buttonStyle(.borderedProminent)
                }
                .padding(24)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(model.themeColor.ignoresSafeArea())
            }
        }
        .preferredColorScheme(model.isDark ? .dark : .light)
        .sheet(item: $bindableModel.shareRequest) { request in
            ShareSheet(items: [request.fileURL])
        }
    }
}
