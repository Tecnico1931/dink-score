import DinkBridgeCore
import UIKit
import WebKit

enum NativeBridge {
    static let handlerName = "dinkNative"

    static var userScript: WKUserScript {
        let source = """
        (function () {
          if (window.DinkNative) return;
          var post = function (payload) {
            try {
              var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(handlerName);
              if (h) h.postMessage(payload);
            } catch (e) {}
          };
          window.DinkNative = {
            platform: 'ios',
            haptic: function (style) {
              post({ type: 'haptic', style: String(style || 'light') });
            },
            setKeepAwake: function (enabled) {
              post({ type: 'keepAwake', enabled: !!enabled });
            },
            shareImage: function (dataUrl, filename) {
              post({ type: 'shareImage', dataUrl: String(dataUrl || ''), filename: String(filename || 'dink-score-result.png') });
            },
            themeChanged: function (color, isDark) {
              post({ type: 'themeChanged', color: String(color || ''), isDark: !!isDark });
            }
          };

          var syncMetaTheme = function () {
            try {
              var meta = document.querySelector('meta[name="theme-color"]');
              if (!meta || !meta.content) return;
              var cs = document.querySelector('meta[name="color-scheme"]');
              var scheme = cs ? String(cs.content || '') : '';
              var isDark = scheme === 'dark' || (scheme !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
              window.DinkNative.themeChanged(meta.content, isDark);
            } catch (e) {}
          };

          if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', syncMetaTheme, { once: true });
          } else {
            syncMetaTheme();
          }

          if (typeof MutationObserver === 'function') {
            var attachObserver = function () {
              var meta = document.querySelector('meta[name="theme-color"]');
              if (!meta) return;
              var obs = new MutationObserver(syncMetaTheme);
              obs.observe(meta, { attributes: true, attributeFilter: ['content'] });
            };
            if (document.head) attachObserver();
            else document.addEventListener('DOMContentLoaded', attachObserver, { once: true });
          }
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }
}

final class BridgeHandler: NSObject, WKScriptMessageHandler {
    private weak var model: WebViewModel?

    init(model: WebViewModel) {
        self.model = model
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == NativeBridge.handlerName,
              message.frameInfo.isMainFrame,
              let senderURL = message.frameInfo.request.url,
              let model,
              AppRouting.isSameOrigin(senderURL, baseURL: model.baseURL),
              let parsed = BridgeMessage.parse(body: message.body) else {
            return
        }

        Task { @MainActor [weak self] in
            guard let model = self?.model else { return }
            switch parsed {
            case .haptic(let style):
                Self.triggerHaptic(style)
            case .keepAwake(let enabled):
                model.keepAwake = enabled
            case .themeChanged(let colorHex, let isDark):
                model.updateTheme(hex: colorHex, isDark: isDark)
            case .shareImage(let data, let filename):
                model.presentShare(data: data, filename: filename)
            }
        }
    }

    @MainActor
    private static func triggerHaptic(_ style: HapticStyle) {
        switch style {
        case .light:
            let g = UIImpactFeedbackGenerator(style: .light)
            g.impactOccurred()
        case .medium:
            let g = UIImpactFeedbackGenerator(style: .medium)
            g.impactOccurred()
        case .heavy:
            let g = UIImpactFeedbackGenerator(style: .heavy)
            g.impactOccurred()
        case .success:
            let g = UINotificationFeedbackGenerator()
            g.notificationOccurred(.success)
        case .warning:
            let g = UINotificationFeedbackGenerator()
            g.notificationOccurred(.warning)
        case .error:
            let g = UINotificationFeedbackGenerator()
            g.notificationOccurred(.error)
        }
    }
}
