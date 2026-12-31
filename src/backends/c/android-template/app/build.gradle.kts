plugins {
    id("com.android.application")
}

// Release signing comes from documented environment variables or Gradle properties, never from
// the repository. Debug APKs keep Gradle's generated debug keystore so they install directly.
val releaseKeystorePath = providers.gradleProperty("laminar.android.keystore").orNull
    ?: System.getenv("ANDROID_KEYSTORE")
    ?: System.getenv("ANDROID_KEYSTORE_PATH")
    ?: providers.gradleProperty("android.injected.signing.store.file").orNull
val releaseStorePassword = providers.gradleProperty("laminar.android.keystorePassword").orNull
    ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
    ?: System.getenv("ANDROID_KEYSTORE_PASS")
    ?: providers.gradleProperty("android.injected.signing.store.password").orNull
val releaseKeyAlias = providers.gradleProperty("laminar.android.keyAlias").orNull
    ?: System.getenv("ANDROID_KEY_ALIAS")
    ?: providers.gradleProperty("android.injected.signing.key.alias").orNull
val releaseKeyPassword = providers.gradleProperty("laminar.android.keyPassword").orNull
    ?: System.getenv("ANDROID_KEY_PASSWORD")
    ?: System.getenv("ANDROID_KEY_PASS")
    ?: providers.gradleProperty("android.injected.signing.key.password").orNull
val releaseSigningConfigured = listOf(
    releaseKeystorePath,
    releaseStorePassword,
    releaseKeyAlias,
    releaseKeyPassword,
).all { !it.isNullOrBlank() }
val releaseRequested = gradle.startParameter.taskNames.any {
    it.contains("Release", ignoreCase = true) || it.contains("bundle", ignoreCase = true)
}
if (releaseRequested && !releaseSigningConfigured) {
    throw GradleException(
        "Release packaging requires signing: set ANDROID_KEYSTORE, ANDROID_KEYSTORE_PASSWORD, " +
            "ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD (or Gradle properties " +
            "laminar.android.keystore, laminar.android.keystorePassword, laminar.android.keyAlias, " +
            "laminar.android.keyPassword). Never commit a keystore.",
    )
}
if (releaseRequested && releaseSigningConfigured && !file(releaseKeystorePath!!).isFile) {
    throw GradleException(
        "Release keystore not found at ${releaseKeystorePath}; set ANDROID_KEYSTORE to a readable " +
            "keystore file outside the repository.",
    )
}

android {
    namespace = "dev.laminar.android"
    compileSdk = {{COMPILE_SDK}}

    defaultConfig {
        applicationId = "{{APPLICATION_ID}}"
        minSdk = {{MIN_SDK}}
        targetSdk = {{TARGET_SDK}}
        versionCode = {{VERSION_CODE}}
        versionName = "{{VERSION_NAME}}"
        ndk {
            abiFilters += listOf("{{ABI}}")
        }
    }

    signingConfigs {
        // Debug builds use Gradle's generated debug keystore. Release keys are read from the
        // environment or Gradle properties above and are never staged into the project.
        getByName("debug") {
        }
        if (releaseSigningConfigured) {
            create("release") {
                storeFile = file(releaseKeystorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("debug")
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = false
            if (releaseSigningConfigured) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }
}

dependencies {
    // SDL2's Java classes are staged under app/src/main/java/org/libsdl/app and libSDL2.so under
    // app/src/main/jniLibs/<abi>; Laminar's NDK clang build supplies libmain.so beside it.
}
