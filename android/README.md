# Dink Score for Android (Trusted Web Activity)

An Android Trusted Web Activity (TWA) wrapper around the live Dink Score PWA (`https://dinkscore.vercel.app`) built with Google's `androidbrowserhelper`.

Because a TWA renders inside the device's Chrome / Custom Tabs engine, offline `sw.js` caching, Web Push notifications (`DelegationService`), WebAuthn Passkeys, camera QR scanning, `navigator.vibrate`, Wake Lock, and Web Share all work directly with zero browser chrome once Digital Asset Links are verified.

```
android/
  build.gradle.kts / settings.gradle.kts / gradle.properties
  gradle/wrapper/               Gradle 9.4.1 wrapper
  app/
    build.gradle.kts            compileSdk 36, minSdk 24, targetSdk 35, dinkBaseUrl override
    src/main/
      AndroidManifest.xml       TWA LauncherActivity, App Links, dinkscore:// scheme, DelegationService, FileProvider
      java/com/example/dinkscore/
        LauncherActivity.java   Custom scheme + deep-link launcher
        LaunchUrlResolver.java  Pure URI validation & dinkscore:// -> https:// mapping
      res/                      Theme colors, adaptive splash, shortcuts, mipmap launcher icons
    src/test/                   Pure JUnit tests for LaunchUrlResolver
```

## Build and test

Requires JDK 17 or 21 and the Android SDK (`ANDROID_HOME`).

```sh
cd android
export JAVA_HOME=/opt/homebrew/opt/openjdk@21
export ANDROID_HOME="$HOME/Library/Android/sdk"

# Unit tests
./gradlew testDebugUnitTest

# Debug APK
./gradlew assembleDebug
```

Override the target URL for local or staging testing:

```sh
./gradlew assembleDebug -PdinkBaseUrl=https://staging.example.test
```

Install the debug APK onto a connected device or emulator:

```sh
"$ANDROID_HOME/platform-tools/adb" install -r app/build/outputs/apk/debug/app-debug.apk
```

## Play Store & Digital Asset Links checklist

1. **Application ID:** Change `namespace` and `applicationId` in `android/app/build.gradle.kts` (and `targetPackage` in `res/xml/shortcuts.xml`) from `com.example.dinkscore` to your production reverse-domain ID.
2. **Icons:** Regenerate mipmap and splash icons from `icons/icon.svg` (and consider Android 8+ adaptive icon layers).
3. **Signing key & `assetlinks.json`:** A TWA hides the URL bar only after Android verifies `https://<host>/.well-known/assetlinks.json` against the APK/AAB signing certificate's SHA-256 fingerprint (from your release keystore or Play App Signing):

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.yourorg.dinkscore",
      "sha256_cert_fingerprints": [
        "AA:BB:CC:...:ZZ"
      ]
    }
  }
]
```

To print your local debug keystore SHA-256 for testing:

```sh
keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android -keypass android | grep SHA256
```

Place `assetlinks.json` in `.well-known/assetlinks.json` at the repo root (`build.cjs` automatically copies `.well-known/` into `public/.well-known/`).
