import java.net.URI

plugins {
    id("com.android.application")
}

val dinkBaseUrl = (providers.gradleProperty("dinkBaseUrl").orNull ?: "https://dinkscore.vercel.app").trim().trimEnd('/')
val parsedBaseUri = URI(dinkBaseUrl)
val dinkHost = parsedBaseUri.host ?: "dinkscore.vercel.app"

android {
    namespace = "com.example.dinkscore"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.example.dinkscore"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        manifestPlaceholders["dinkHost"] = dinkHost
        manifestPlaceholders["dinkLaunchUrl"] = dinkBaseUrl

        val escapedBaseUrl = dinkBaseUrl.replace("\\", "\\\\").replace("\"", "\\\"")
        val assetStatements = "[{\\\"relation\\\":[\\\"delegate_permission/common.handle_all_urls\\\"],\\\"target\\\":{\\\"namespace\\\":\\\"web\\\",\\\"site\\\":\\\"$escapedBaseUrl\\\"}}]"
        resValue("string", "asset_statements", assetStatements)
    }

    buildFeatures {
        resValues = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.6.2")
    implementation("androidx.browser:browser:1.10.0")
    testImplementation("junit:junit:4.13.2")
}
