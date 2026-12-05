package com.example.dinkscore;

import org.junit.Test;
import static org.junit.Assert.*;

public class LaunchUrlResolverTest {
    private static final String BASE = "https://dinkscore.vercel.app";

    @Test
    public void resolvesSameOriginHttpsLinks() {
        String url = "https://dinkscore.vercel.app/?c=ABCD12#game=1234";
        assertEquals(url, LaunchUrlResolver.resolve(url, BASE));
    }

    @Test
    public void rejectsForeignOriginsAndUnsafeSchemes() {
        assertNull(LaunchUrlResolver.resolve("https://evil.example/?c=ABCD12", BASE));
        assertNull(LaunchUrlResolver.resolve("http://dinkscore.vercel.app/", BASE));
        assertNull(LaunchUrlResolver.resolve("file:///etc/passwd", BASE));
        assertNull(LaunchUrlResolver.resolve("", BASE));
        assertNull(LaunchUrlResolver.resolve(null, BASE));
    }

    @Test
    public void mapsCustomSchemeToBaseOrigin() {
        assertEquals(
                "https://dinkscore.vercel.app/join?c=ABCD12",
                LaunchUrlResolver.resolve("dinkscore://join?c=ABCD12", BASE)
        );
        assertEquals(
                "https://dinkscore.vercel.app/#watch=0123456789abcdef0123456789abcdef.1234",
                LaunchUrlResolver.resolve("dinkscore:///#watch=0123456789abcdef0123456789abcdef.1234", BASE)
        );
    }

    @Test
    public void supportsTrailingSlashBaseOverride() {
        assertEquals(
                "http://127.0.0.1:3000/play",
                LaunchUrlResolver.resolve("dinkscore://play", "http://127.0.0.1:3000/")
        );
    }
}
