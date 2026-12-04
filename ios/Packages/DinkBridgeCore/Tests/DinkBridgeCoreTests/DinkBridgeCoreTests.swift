import XCTest
@testable import DinkBridgeCore

final class DinkBridgeCoreTests: XCTestCase {
    func testResolveLaunchURLDefaultsAndOverrides() {
        XCTAssertEqual(
            AppRouting.resolveLaunchURL(baseURLString: nil).absoluteString,
            "https://dinkscore.vercel.app"
        )
        XCTAssertEqual(
            AppRouting.resolveLaunchURL(baseURLString: "").absoluteString,
            "https://dinkscore.vercel.app"
        )
        XCTAssertEqual(
            AppRouting.resolveLaunchURL(baseURLString: "$(DINK_BASE_URL)").absoluteString,
            "https://dinkscore.vercel.app"
        )
        XCTAssertEqual(
            AppRouting.resolveLaunchURL(baseURLString: "http://127.0.0.1:3000").absoluteString,
            "http://127.0.0.1:3000"
        )
        XCTAssertEqual(
            AppRouting.resolveLaunchURL(baseURLString: "javascript:alert(1)").absoluteString,
            "https://dinkscore.vercel.app"
        )
    }

    func testShouldUseAppBoundDomainsOnlyForProductionHost() {
        XCTAssertTrue(AppRouting.shouldUseAppBoundDomains(baseURL: URL(string: "https://dinkscore.vercel.app")!))
        XCTAssertFalse(AppRouting.shouldUseAppBoundDomains(baseURL: URL(string: "http://127.0.0.1:3000")!))
        XCTAssertFalse(AppRouting.shouldUseAppBoundDomains(baseURL: URL(string: "https://staging.example.test")!))
    }

    func testInAppNavigationAllowsSameOriginAndDuprFramesOnly() {
        let base = URL(string: "https://dinkscore.vercel.app")!
        XCTAssertTrue(AppRouting.isInAppNavigation(URL(string: "https://dinkscore.vercel.app/?club=ABC123")!, baseURL: base))
        XCTAssertTrue(AppRouting.isInAppNavigation(URL(string: "https://dashboard.dupr.com/login")!, baseURL: base))
        XCTAssertTrue(AppRouting.isInAppNavigation(URL(string: "about:blank")!, baseURL: base))
        XCTAssertFalse(AppRouting.isInAppNavigation(URL(string: "https://evil.example/phish")!, baseURL: base))
        XCTAssertFalse(AppRouting.isInAppNavigation(URL(string: "http://dinkscore.vercel.app/")!, baseURL: base))
    }

    func testResolveDeepLinkAcceptsSameOriginAndCustomSchemeRejectsOthers() {
        let base = URL(string: "https://dinkscore.vercel.app")!

        let sameOrigin = URL(string: "https://dinkscore.vercel.app/?c=ABCD12#game=1234")!
        XCTAssertEqual(AppRouting.resolveDeepLink(sameOrigin, baseURL: base), sameOrigin)

        let foreign = URL(string: "https://evil.example/?c=ABCD12")!
        XCTAssertNil(AppRouting.resolveDeepLink(foreign, baseURL: base))

        let customJoin = URL(string: "dinkscore://join?c=ABCD12")!
        XCTAssertEqual(
            AppRouting.resolveDeepLink(customJoin, baseURL: base)?.absoluteString,
            "https://dinkscore.vercel.app/join?c=ABCD12"
        )

        let customRootFragment = URL(string: "dinkscore:///#watch=0123456789abcdef0123456789abcdef.1234")!
        XCTAssertEqual(
            AppRouting.resolveDeepLink(customRootFragment, baseURL: base)?.absoluteString,
            "https://dinkscore.vercel.app/#watch=0123456789abcdef0123456789abcdef.1234"
        )

        let badScheme = URL(string: "file:///etc/passwd")!
        XCTAssertNil(AppRouting.resolveDeepLink(badScheme, baseURL: base))
    }

    func testRGBColorParse() {
        let light = RGBColor.parse(hex: "#F2F4F7")
        XCTAssertNotNil(light)
        XCTAssertEqual(light!.red, 242.0 / 255.0, accuracy: 0.001)
        XCTAssertEqual(light!.green, 244.0 / 255.0, accuracy: 0.001)
        XCTAssertEqual(light!.blue, 247.0 / 255.0, accuracy: 0.001)

        let short = RGBColor.parse(hex: "#0A0")
        XCTAssertNotNil(short)
        XCTAssertEqual(short!.green, 170.0 / 255.0, accuracy: 0.001)

        XCTAssertNil(RGBColor.parse(hex: "not-a-color"))
    }

    func testBridgeMessageParsing() {
        XCTAssertEqual(
            BridgeMessage.parse(body: ["type": "haptic", "style": "success"]),
            .haptic(.success)
        )
        XCTAssertEqual(
            BridgeMessage.parse(body: ["type": "haptic", "style": "unknown"]),
            .haptic(.light)
        )
        XCTAssertEqual(
            BridgeMessage.parse(body: ["type": "keepAwake", "enabled": true]),
            .keepAwake(true)
        )
        XCTAssertEqual(
            BridgeMessage.parse(body: ["type": "themeChanged", "color": "#0A0F17", "isDark": true]),
            .themeChanged(colorHex: "#0A0F17", isDark: true)
        )

        let pngBytes = Data([0x89, 0x50, 0x4E, 0x47])
        let dataURL = "data:image/png;base64," + pngBytes.base64EncodedString()
        XCTAssertEqual(
            BridgeMessage.parse(body: ["type": "shareImage", "dataUrl": dataURL, "filename": "../card?.png"]),
            .shareImage(data: pngBytes, filename: "card.png")
        )
        XCTAssertNil(BridgeMessage.parse(body: ["type": "shareImage", "dataUrl": "https://evil.example/x.png"]))
        XCTAssertNil(BridgeMessage.parse(body: ["type": "unknown"]))
    }
}
