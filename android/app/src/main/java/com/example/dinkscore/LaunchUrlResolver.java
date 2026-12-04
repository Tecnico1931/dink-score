package com.example.dinkscore;

import java.net.URI;
import java.net.URISyntaxException;

/**
 * Pure URI resolver for incoming deep links and custom scheme launches.
 */
public final class LaunchUrlResolver {
    public static final String DEFAULT_BASE_URL = "https://dinkscore.vercel.app";
    public static final String CUSTOM_SCHEME = "dinkscore";

    private LaunchUrlResolver() {}

    public static String resolve(String incomingUrl, String baseUrl) {
        String safeBase = normalizeBase(baseUrl);
        if (incomingUrl == null || incomingUrl.trim().isEmpty()) {
            return null;
        }

        URI incoming;
        URI base;
        try {
            incoming = new URI(incomingUrl.trim());
            base = new URI(safeBase);
        } catch (URISyntaxException e) {
            return null;
        }

        String scheme = incoming.getScheme();
        if (scheme == null) {
            return null;
        }
        String lowerScheme = scheme.toLowerCase();

        if ("https".equals(lowerScheme) || "http".equals(lowerScheme)) {
            if (isSameOrigin(incoming, base)) {
                return incoming.toString();
            }
            return null;
        }

        if (!CUSTOM_SCHEME.equals(lowerScheme)) {
            return null;
        }

        String hostSegment = incoming.getRawAuthority() != null ? incoming.getRawAuthority() : "";
        String rawPath = incoming.getRawPath() != null ? incoming.getRawPath() : "";
        StringBuilder path = new StringBuilder();
        if (!hostSegment.isEmpty()) {
            path.append('/').append(hostSegment);
        }
        if (!rawPath.isEmpty()) {
            if (!rawPath.startsWith("/")) {
                path.append('/');
            }
            path.append(rawPath);
        }
        if (path.length() == 0) {
            path.append('/');
        }

        StringBuilder result = new StringBuilder(safeBase);
        result.append(path);
        if (incoming.getRawQuery() != null && !incoming.getRawQuery().isEmpty()) {
            result.append('?').append(incoming.getRawQuery());
        }
        if (incoming.getRawFragment() != null && !incoming.getRawFragment().isEmpty()) {
            result.append('#').append(incoming.getRawFragment());
        }
        return result.toString();
    }

    private static String normalizeBase(String baseUrl) {
        if (baseUrl == null || baseUrl.trim().isEmpty()) {
            return DEFAULT_BASE_URL;
        }
        String trimmed = baseUrl.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed.isEmpty() ? DEFAULT_BASE_URL : trimmed;
    }

    private static boolean isSameOrigin(URI a, URI b) {
        if (a.getScheme() == null || b.getScheme() == null || a.getHost() == null || b.getHost() == null) {
            return false;
        }
        return a.getScheme().equalsIgnoreCase(b.getScheme())
                && a.getHost().equalsIgnoreCase(b.getHost())
                && effectivePort(a) == effectivePort(b);
    }

    private static int effectivePort(URI u) {
        if (u.getPort() != -1) {
            return u.getPort();
        }
        if ("https".equalsIgnoreCase(u.getScheme())) {
            return 443;
        }
        if ("http".equalsIgnoreCase(u.getScheme())) {
            return 80;
        }
        return -1;
    }
}
