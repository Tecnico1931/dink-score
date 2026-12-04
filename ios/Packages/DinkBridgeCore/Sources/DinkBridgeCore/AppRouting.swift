import Foundation

public enum AppRouting {
    public static let defaultBaseURLString = "https://dinkscore.vercel.app"
    public static let customScheme = "dinkscore"
    public static let appBoundHosts: Set<String> = ["dinkscore.vercel.app"]
    public static let inAppIframeHosts: Set<String> = ["dashboard.dupr.com", "uat.dupr.gg"]

    public static func resolveLaunchURL(baseURLString: String?) -> URL {
        let trimmed = (baseURLString ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty,
           let url = URL(string: trimmed),
           let scheme = url.scheme?.lowercased(),
           scheme == "https" || scheme == "http",
           url.host != nil {
            return url
        }
        return URL(string: defaultBaseURLString)!
    }

    public static func shouldUseAppBoundDomains(baseURL: URL) -> Bool {
        guard let host = baseURL.host?.lowercased() else { return false }
        return appBoundHosts.contains(host)
    }

    public static func isSameOrigin(_ url: URL, baseURL: URL) -> Bool {
        guard let urlScheme = url.scheme?.lowercased(),
              let baseScheme = baseURL.scheme?.lowercased(),
              let urlHost = url.host?.lowercased(),
              let baseHost = baseURL.host?.lowercased() else {
            return false
        }
        return urlScheme == baseScheme && urlHost == baseHost && effectivePort(url) == effectivePort(baseURL)
    }

    public static func isInAppNavigation(_ url: URL, baseURL: URL) -> Bool {
        if isSameOrigin(url, baseURL: baseURL) {
            return true
        }
        guard let scheme = url.scheme?.lowercased() else {
            return false
        }
        if scheme == "about" || scheme == "blob" || scheme == "data" {
            return true
        }
        if scheme == "https", let host = url.host?.lowercased(), inAppIframeHosts.contains(host) {
            return true
        }
        return false
    }

    public static func resolveDeepLink(_ incoming: URL, baseURL: URL) -> URL? {
        guard let scheme = incoming.scheme?.lowercased() else {
            return nil
        }

        if scheme == "https" || scheme == "http" {
            return isSameOrigin(incoming, baseURL: baseURL) ? incoming : nil
        }

        guard scheme == customScheme else {
            return nil
        }

        guard var baseComponents = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              let incomingComponents = URLComponents(url: incoming, resolvingAgainstBaseURL: false) else {
            return nil
        }

        let hostSegment = incomingComponents.host ?? ""
        let rawPath = incomingComponents.percentEncodedPath
        var combinedPath = ""
        if !hostSegment.isEmpty {
            let encodedHost = hostSegment.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? hostSegment
            combinedPath = "/" + encodedHost
        }
        if !rawPath.isEmpty {
            combinedPath += rawPath.hasPrefix("/") ? rawPath : "/" + rawPath
        }
        if combinedPath.isEmpty {
            combinedPath = "/"
        }

        baseComponents.percentEncodedPath = combinedPath
        baseComponents.percentEncodedQuery = incomingComponents.percentEncodedQuery
        baseComponents.percentEncodedFragment = incomingComponents.percentEncodedFragment
        return baseComponents.url
    }

    private static func effectivePort(_ url: URL) -> Int? {
        if let port = url.port {
            return port
        }
        switch url.scheme?.lowercased() {
        case "https": return 443
        case "http": return 80
        default: return nil
        }
    }
}
