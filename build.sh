#!/bin/bash
# GASAN ACADEMY - Android layihəsini yığır (GitHub Actions bunu işə salır)
set -e
mkdir -p src/main/assets src/main/java/az/gasan/academy src/main/res/drawable src/main/res/values src/main/res/mipmap-anydpi-v26 src/main/res/mipmap-xxxhdpi
cp index.html src/main/assets/index.html
cp MainActivity.java src/main/java/az/gasan/academy/MainActivity.java
cp icon_fg.png src/main/res/drawable/ic_fg.png
cp icon_legacy.png src/main/res/mipmap-xxxhdpi/ic_launcher.png

cat > src/main/res/values/colors.xml <<'EOF1'
<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_bg">#0A1A35</color>
</resources>
EOF1

cat > src/main/res/mipmap-anydpi-v26/ic_launcher.xml <<'EOF2'
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_bg"/>
    <foreground android:drawable="@drawable/ic_fg"/>
</adaptive-icon>
EOF2

cat > settings.gradle <<'EOF3'
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = 'gasanacademy'
EOF3

cat > build.gradle <<'EOF4'
plugins {
    id 'com.android.application' version '8.5.2'
}

def vc = (project.findProperty('vc') ?: '1').toString().toInteger()
def ks = file('gasan.jks')

android {
    namespace 'az.gasan.academy'
    compileSdk 34

    defaultConfig {
        applicationId 'az.gasan.academy'
        minSdk 24
        targetSdk 34
        versionCode vc
        versionName "1.${vc}"
    }

    signingConfigs {
        rel {
            if (ks.exists()) {
                storeFile ks
                storePassword 'gasan2027'
                keyAlias 'gasan'
                keyPassword 'gasan2027'
            }
        }
    }

    buildTypes {
        release {
            minifyEnabled false
            signingConfig ks.exists() ? signingConfigs.rel : signingConfigs.debug
        }
    }

    lint {
        checkReleaseBuilds false
        abortOnError false
    }

    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

dependencies {
    implementation 'androidx.webkit:webkit:1.11.0'
}
EOF4

cat > src/main/AndroidManifest.xml <<'EOF5'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.microphone" android:required="false" />

    <application
        android:label="GASAN ACADEMY"
        android:icon="@mipmap/ic_launcher"
        android:theme="@android:style/Theme.Material.NoActionBar">

        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:windowSoftInputMode="adjustResize"
            android:configChanges="orientation|screenSize|keyboardHidden|uiMode">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
EOF5
echo "build.sh tamamlandı"
