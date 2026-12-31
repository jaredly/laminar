plugins {
    id("com.android.application")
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
        // Debug builds use Gradle's generated debug keystore. Release keys are supplied from the
        // environment or Gradle properties in the release packaging phase, never from the repo.
        getByName("debug") {
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("debug")
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = false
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
