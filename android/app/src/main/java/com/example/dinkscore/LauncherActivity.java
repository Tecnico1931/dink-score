package com.example.dinkscore;

import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;

public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    private static final String DEFAULT_URL_META = "android.support.customtabs.trusted.DEFAULT_URL";

    @Override
    protected Uri getLaunchingUrl() {
        Intent intent = getIntent();
        Uri data = intent != null ? intent.getData() : null;
        if (data != null) {
            String resolved = LaunchUrlResolver.resolve(data.toString(), readDefaultBaseUrl());
            if (resolved != null) {
                return Uri.parse(resolved);
            }
        }
        return super.getLaunchingUrl();
    }

    private String readDefaultBaseUrl() {
        try {
            ApplicationInfo info = getPackageManager().getApplicationInfo(getPackageName(), PackageManager.GET_META_DATA);
            Bundle meta = info.metaData;
            if (meta != null) {
                String value = meta.getString(DEFAULT_URL_META);
                if (value != null && !value.trim().isEmpty()) {
                    return value.trim();
                }
            }
        } catch (PackageManager.NameNotFoundException ignored) {
        }
        return LaunchUrlResolver.DEFAULT_BASE_URL;
    }
}
