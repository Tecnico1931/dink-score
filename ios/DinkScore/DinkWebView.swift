import DinkBridgeCore
import SafariServices
import SwiftUI
import UIKit
import WebKit

struct DinkWebView: UIViewRepresentable {
    var model: WebViewModel

    func makeCoordinator() -> Coordinator {
        Coordinator(model: model)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.limitsNavigationsToAppBoundDomains = AppRouting.shouldUseAppBoundDomains(baseURL: model.baseURL)
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let controller = WKUserContentController()
        controller.addUserScript(NativeBridge.userScript)
        controller.add(context.coordinator.bridgeHandler, name: NativeBridge.handlerName)
        config.userContentController = controller

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = true
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear

        let initialURL = model.pendingURL ?? model.baseURL
        if let pending = model.pendingURL {
            context.coordinator.lastLoadedPendingURL = pending
            Task { @MainActor in
                if model.pendingURL == pending {
                    model.pendingURL = nil
                }
            }
        }
        context.coordinator.lastReloadToken = model.reloadToken
        webView.load(URLRequest(url: initialURL))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if let pending = model.pendingURL, context.coordinator.lastLoadedPendingURL != pending {
            context.coordinator.lastLoadedPendingURL = pending
            Task { @MainActor in
                if model.pendingURL == pending {
                    model.pendingURL = nil
                }
            }
            webView.load(URLRequest(url: pending))
        } else if context.coordinator.lastReloadToken != model.reloadToken {
            context.coordinator.lastReloadToken = model.reloadToken
            if webView.url != nil {
                webView.reload()
            } else {
                webView.load(URLRequest(url: model.baseURL))
            }
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: NativeBridge.handlerName)
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let model: WebViewModel
        let bridgeHandler: BridgeHandler
        var lastReloadToken = 0
        var lastLoadedPendingURL: URL?

        init(model: WebViewModel) {
            self.model = model
            self.bridgeHandler = BridgeHandler(model: model)
        }

        // MARK: - WKNavigationDelegate

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }

            if AppRouting.isInAppNavigation(url, baseURL: model.baseURL) {
                decisionHandler(.allow)
                return
            }

            // External links leave the app shell safely via SFSafariViewController or system handler.
            if navigationAction.navigationType == .linkActivated || navigationAction.targetFrame?.isMainFrame == true {
                openExternal(url)
            }
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            Task { @MainActor in
                model.isInitialLoading = false
                model.loadError = nil
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            handleLoadError(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            handleLoadError(error)
        }

        private func handleLoadError(_ error: Error) {
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
                return
            }
            Task { @MainActor in
                model.isInitialLoading = false
                model.loadError = error.localizedDescription
            }
        }

        // MARK: - WKUIDelegate

        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKPermissionDecision) -> Void
        ) {
            let expectedHost = model.baseURL.host?.lowercased()
            if type == .camera, let expectedHost, origin.host.lowercased() == expectedHost {
                decisionHandler(.grant)
            } else {
                decisionHandler(.prompt)
            }
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            guard let url = navigationAction.request.url else { return nil }
            if AppRouting.isSameOrigin(url, baseURL: model.baseURL) {
                webView.load(URLRequest(url: url))
            } else {
                openExternal(url)
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            presentAlert(title: nil, message: message, actions: [
                UIAlertAction(title: "OK", style: .default) { _ in completionHandler() }
            ], onUnavailable: completionHandler)
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            presentAlert(title: nil, message: message, actions: [
                UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) },
                UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) }
            ], onUnavailable: { completionHandler(false) })
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptTextInputPanelWithPrompt prompt: String,
            defaultText: String?,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (String?) -> Void
        ) {
            guard let presenter = Self.topViewController() else {
                completionHandler(nil)
                return
            }
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
                completionHandler(alert.textFields?.first?.text)
            })
            presenter.present(alert, animated: true)
        }

        // MARK: - Helpers

        private func openExternal(_ url: URL) {
            Task { @MainActor in
                let scheme = url.scheme?.lowercased()
                if scheme == "https" || scheme == "http", let presenter = Self.topViewController() {
                    let safari = SFSafariViewController(url: url)
                    presenter.present(safari, animated: true)
                } else {
                    UIApplication.shared.open(url)
                }
            }
        }

        private func presentAlert(title: String?, message: String, actions: [UIAlertAction], onUnavailable: @escaping () -> Void) {
            Task { @MainActor in
                guard let presenter = Self.topViewController() else {
                    onUnavailable()
                    return
                }
                let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
                for action in actions {
                    alert.addAction(action)
                }
                presenter.present(alert, animated: true)
            }
        }

        @MainActor
        private static func topViewController() -> UIViewController? {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let window = scenes.flatMap { $0.windows }.first(where: { $0.isKeyWindow }) ?? scenes.first?.windows.first
            var top = window?.rootViewController
            while let presented = top?.presentedViewController {
                top = presented
            }
            return top
        }
    }
}
