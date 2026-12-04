# Dink Score for iOS

A SwiftUI + `WKWebView` wrapper around the live Dink Score PWA (`https://dinkscore.vercel.app`) with a thin native bridge (`window.DinkNative`) for iOS capabilities that Safari/PWA sandboxing restricts.

```
ios/
  DinkScore.xcodeproj        iOS 17+ app target (iPhone & iPad), folder-synchronised groups
  DinkScore/                 SwiftUI shell, WKWebView host, NativeBridge, ShareSheet, Assets
  Config/                    Info.plist (DinkBaseURL, WKAppBoundDomains, camera/photos usage, URL scheme) and entitlements
  Packages/DinkBridgeCore/   Pure Swift package tested on macOS: routing, deep links, bridge message parsing
```

## What the native bridge adds

- **App-Bound Domains (`WKAppBoundDomains`):** Keeps `sw.js` Service Worker caching, offline fallback, and `localStorage` outbox intact on `dinkscore.vercel.app`. Automatically bypassed when `DINK_BASE_URL` is overridden to a staging/local URL.
- **Native haptics (`window.DinkNative.haptic`):** `UIImpactFeedbackGenerator` on point taps and `UINotificationFeedbackGenerator` on wins (since `navigator.vibrate` is unavailable on iOS).
- **Screen wake lock (`window.DinkNative.setKeepAwake`):** Ties `UIApplication.shared.isIdleTimerDisabled` to the live court screen and re-applies on `scenePhase` changes.
- **Native share & save (`window.DinkNative.shareImage`):** Presents `UIActivityViewController` for result and year-in-review PNG cards (WKWebView does not support `<a download>` on `blob:` URLs).
- **Camera & external links:** Grants same-origin camera permission for QR Watch linking; opens third-party links in `SFSafariViewController`.
- **Deep links:** Supports `dinkscore://` custom scheme links and same-origin `https://dinkscore.vercel.app/...` links.

## Build and test (on a Mac with Xcode)

```sh
# Pure Swift routing & bridge parser tests
swift test --package-path ios/Packages/DinkBridgeCore

# Unsigned iOS device build
xcodebuild -project ios/DinkScore.xcodeproj -scheme DinkScore -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build

# Unsigned iOS Simulator build
xcodebuild -project ios/DinkScore.xcodeproj -scheme DinkScore -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

Override the target URL for local or staging testing:

```sh
xcodebuild -project ios/DinkScore.xcodeproj -scheme DinkScore -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO DINK_BASE_URL=http://127.0.0.1:3000 build
```

## Run on your own iPhone

1. Open `ios/DinkScore.xcodeproj` in Xcode.
2. Select the `DinkScore` target -> **Signing & Capabilities** -> pick your Team and replace `com.example.DinkScore` with your own bundle identifier.
3. Connect your iPhone (with Developer Mode enabled) and press **Run**.

## App Store release checklist

- **Icon:** Replace `AppIcon-1024.png` (currently upscaled from `icons/icon-512.png`) with a crisp 1024x1024 PNG rendered from `icons/icon.svg`.
- **Associated Domains (paid Apple Developer Team):** Add `applinks:dinkscore.vercel.app` and `webcredentials:dinkscore.vercel.app` to `ios/Config/DinkScore.entitlements` (for Universal Links and shared Safari/App Passkeys), and deploy `.well-known/apple-app-site-association`:

```json
{
  "applinks": {
    "details": [
      {
        "appIDs": ["TEAM_ID.com.yourorg.dinkscore"],
        "components": [{ "/": "/*" }]
      }
    ]
  },
  "webcredentials": {
    "apps": ["TEAM_ID.com.yourorg.dinkscore"]
  }
}
```

- **App Store Review Guideline 4.2:** Apple commonly rejects bare WebView wrappers. Before submitting to the App Store, consider bundling the `watch/` WatchKit companion target inside this app or adding native widgets / Live Activities alongside the `DinkNative` bridge.
- **Push notifications:** `WKWebView` does not expose `PushManager`; native iOS push requires APNs registration wired into the existing backend (`api/live.js` / `api/_push.js`, respecting Vercel's 12-function limit).
