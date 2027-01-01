# Generic Android Gradle template

This directory is the pinned Gradle/AGP packaging template introduced in phase 3 of
`docs/plans/game-2d-android-c.md` and extended with multi-ABI and release AAB packaging in phase 6.
It stays generic (no game-2d content), keeps `icon`/resources/`MainActivity` minimal, and bumps
`ANDROID_TEMPLATE_VERSION` in `src/backends/c/boundary.ts` when its layout changes. The template
files' SHA-256 tree fingerprint and the pinned template version both join the toolchain/build
fingerprint.

## Pinned toolchain baseline

The first cut is tested against this pinned Android baseline (also recorded in
`src/backends/c/android-baseline.ts`):

| Component | Baseline |
| --- | --- |
| Android SDK platform | `android-35` (compileSdk/targetSdk default 35, minSdk default 24) |
| Android SDK build-tools | `35.0.0` (any installed build-tools version is probed and fingerprinted) |
| Android NDK | r27c (`27.2.12479018`) or newer: 16 KB page-size support required |
| JDK | 17 |
| Gradle / Gradle wrapper | `8.11.1` (pinned in `gradle/wrapper/gradle-wrapper.properties`) |
| Android Gradle Plugin | `8.7.3` (pinned in `build.gradle.kts`) |
| SDL2 Android source/artifacts | `2.30.10` |

The build resolves tools from explicit environment variables and probes every version into the
toolchain fingerprint:

- SDK: `ANDROID_SDK_ROOT` or `ANDROID_HOME` (must contain `platforms/android-<compileSdk>` and
  `build-tools/<version>`).
- NDK: `ANDROID_NDK_HOME` or `ANDROID_NDK_ROOT` (NDK layout), or `ANDROID_NDK_CLANG` for an
  explicit clang executable.
- Gradle: `ANDROID_GRADLE`/`GRADLE` or `gradle` on `PATH`. The pinned wrapper version from the
  template is also fingerprinted.
- Java: `ANDROID_JAVA`, `ANDROID_JAVA_HOME`/`JAVA_HOME`'s `bin/java`, or `java` on `PATH`.
- adb: `ANDROID_ADB`, `<sdk>/platform-tools/adb`, or `adb` on `PATH`.
- Prepared SDL2 root: `ANDROID_SDL2_ROOT`, otherwise the documented cache location
  `$LAMINAR_CACHE/android-sdl2` (or `~/.cache/laminar/android-sdl2`). Every requested ABI's
  `lib/<abi>/libSDL2.so` must be present.

Missing tools are `assembly/tool-missing` diagnostics naming the missing tool or environment
variable; a missing prepared SDL2 root is `assembly/library-missing` with the preparation command.

## Prepare SDL2 once per machine / CI

Ordinary builds never download anything. Prepare the pinned SDL2 Android root once:

```sh
bun run android:prepare-sdl2
# or: bun run android:prepare-sdl2 --root /opt/laminar/android-sdl2 --abi arm64-v8a,x86_64
# then: export ANDROID_SDL2_ROOT=/opt/laminar/android-sdl2
```

The command downloads the pinned SDL2 release (or accepts `--archive <file>` for an offline copy),
copies headers and `SDLActivity` Java sources, cross-compiles `libSDL2.so` for `arm64-v8a` and/or
`x86_64` with the NDK CMake toolchain (requires `cmake`, `ninja`, `tar`), and records the version
in `version.txt`. Re-running it with the same version is a no-op; after preparation builds work
offline. CI provisioning should install JDK 17, Android command-line tools, then accept licenses and
install `platforms;android-35`, `build-tools;35.0.0`, `platform-tools`, and NDK `27.2.12479018`,
place Gradle 8.11.1 on `PATH` (or `ANDROID_GRADLE`), set `ANDROID_SDK_ROOT`/`ANDROID_HOME` and
`ANDROID_NDK_HOME`, and run `bun run android:prepare-sdl2` (or cache the prepared root and set
`ANDROID_SDL2_ROOT`). CI can then run the guarded `test/platforms/c-android-package.test.ts`
integration suite; without the toolchain those cases skip visibly with `UNAVAILABLE` naming the
missing SDK/NDK/Gradle/Java/adb/SDL2.

## `android.json` metadata, defaults and validation

An `android.json` beside the app (or `<app-name>.android.json` when several applications share
one directory; it takes precedence over the directory-wide `android.json`) is optional for debug
APK builds and looks like:

```json
{
    "applicationId": "dev.laminar.pong",
    "label": "Pong",
    "versionName": "1.0",
    "versionCode": 1,
    "minSdk": 24,
    "compileSdk": 35,
    "targetSdk": 35,
    "abis": ["arm64-v8a", "x86_64"],
    "orientation": "sensorLandscape",
    "icon": "icon.png",
    "artifact": "apk"
}
```

Defaults are `label` = app filename stem, `applicationId` = `dev.laminar.<app>`,
`versionName` = `1.0`, `versionCode` = 1, `minSdk` = 24, `compileSdk`/`targetSdk` = 35,
`abis` = `["arm64-v8a"]`, `orientation` = `sensorLandscape`, and `artifact` = `apk`.
`applicationId` must be explicit for `artifact: "aab"`; unknown fields are rejected.

- `abis` accepts one or more of `arm64-v8a` and `x86_64` (duplicates, an empty list and unsupported
  ABIs such as `armeabi-v7a` are rejected with a clear `android/invalid-config` diagnostic).
  The first ABI is the check/preview target; every ABI is emitted and compiled separately with its
  own target triple, target key and generated `LM_ABI_FINGERPRINT` so no ABI claims another ABI's
  target fingerprint.
- `icon` is a relative `.png` or `.xml` path inside the application directory. The file must exist,
  be non-empty, and have a valid PNG signature or XML resource root; it is staged as
  `res/drawable/ic_launcher.<ext>` (replacing the built-in vector icon). The icon bytes join the
  artifact fingerprint but are excluded from the native C compile cache.
- `minSdk` must be at least 21 and no greater than `compileSdk`; `targetSdk` must be between
  `minSdk` and `compileSdk`.
- `orientation` must be one of Android's activity `screenOrientation` values.
- `artifact` is `apk` for an installable debug APK or `aab` for a release Android App Bundle.

## Debug APK and release AAB outputs

- `artifact: "apk"` (default) runs Gradle's `assembleDebug` task and uses Gradle's generated debug
  keystore so the APK installs directly with `adb install -r`. The package is copied to the artifact
  root as `<appName>.apk` with kind `android-apk`.
- `artifact: "aab"` runs Gradle's `bundleRelease` task. The bundle is copied to the artifact root as
  `<appName>.aab` with kind `android-aab`. Release builds require explicit `applicationId` and
  release signing keys; `laminar run --target android` only supports installable debug APKs and
  reports a clear diagnostic for an AAB project.

Release signing keys come from environment variables or Gradle properties, never from a committed
keystore (the keystore is not staged or copied into the artifact):

| Field | Environment | Gradle property |
| --- | --- | --- |
| Keystore path | `ANDROID_KEYSTORE` (or `ANDROID_KEYSTORE_PATH`) | `laminar.android.keystore` |
| Store password | `ANDROID_KEYSTORE_PASSWORD` (or `ANDROID_KEYSTORE_PASS`) | `laminar.android.keystorePassword` |
| Key alias | `ANDROID_KEY_ALIAS` | `laminar.android.keyAlias` |
| Key password | `ANDROID_KEY_PASSWORD` (or `ANDROID_KEY_PASS`) | `laminar.android.keyPassword` |

Gradle properties are read from the user Gradle home (`$GRADLE_USER_HOME/gradle.properties` or
`~/.gradle/gradle.properties`), `ORG_GRADLE_PROJECT_*` environment variables, or the standard
`android.injected.signing.*` properties. Missing/incomplete signing or a missing keystore fails the
build with `assembly/release-signing` (and the generated Gradle script also fails clear before a
release task); never commit a keystore to the repository.

## Multi-ABI and per-ABI build/cache separation

For a multi-ABI `android.json`, the compiler emits the C boundary once per ABI with that ABI's own
target config, target key and `abiFingerprint`; generated C lives under
`<module>/laminar_generated/<abi>/` for each ABI. Laminar then compiles each ABI's `libmain.so`
with NDK clang directly (`--target=<triple><minSdk>`, `-std=c11`, existing warnings/optimization,
`-fPIC -shared`, `-lSDL2 -llog -lm`, `-Wl,--no-undefined`, `-Wl,-z,max-page-size=16384`) into
`app/src/main/jniLibs/<abi>/libmain.so` and copies that ABI's prepared `libSDL2.so` beside it.
Each ABI's native compile has its own cache entry keyed by its triple/target key/fingerprint and
compile inputs; adding a second ABI reuses the existing ABI's cached `libmain.so` and compiles only
the new ABI. All `.so` files from every ABI are placed in one Gradle project and packaged into a
single universal APK or AAB. Single-ABI debug builds remain the fast default.

Gradle only packages the staged project (`assembleDebug` or `bundleRelease`). The native compile is
cached separately from `android.json`/icon/recipe metadata, so a packaging-only change reruns Gradle
without recompiling C; unchanged inputs reuse the complete artifact cache. The staged recipe records
per-ABI targets (`abiTargets`), SDK/NDK/Gradle/SDL2/template identities, the canonical `android.json`
metadata and output format; the artifact description records the `android-apk`/`android-aab` kind
and package metadata including ABI list, version and per-ABI target keys/fingerprints.

## Package checks

`src/backends/c/android-package.ts` provides toolchain-free zip/module/native-lib layout and 16 KB
native page-alignment checks for both APKs (`AndroidManifest.xml`, `classes.dex`,
`lib/<abi>/lib{main,SDL2}.so`) and AABs (`BundleConfig.pb`, `base/manifest/AndroidManifest.xml`,
`base/dex/classes.dex`, `base/lib/<abi>/lib{main,SDL2}.so`). Tests additionally use `bundletool`
(AAB validate/manifest identity), `apkanalyzer` (APK package/version identity) and `aapt2` where
available, falling back to zip checks when those tools are absent. Ordinary builds never require
`bundletool`/`apkanalyzer`.

## Placeholders

The template files use literal `{{NAME}}` tokens:

| Token | Meaning | Development default |
| --- | --- | --- |
| `{{PROJECT_NAME}}` | Gradle root project name | app filename stem |
| `{{APPLICATION_ID}}` | Android package id (release builds require `android.json`) | `dev.laminar.<app>` |
| `{{APP_LABEL}}` | Launcher label (`strings.xml`) | app title/file stem |
| `{{VERSION_NAME}}` | Android `versionName` | `1.0` |
| `{{VERSION_CODE}}` | Android `versionCode` | `1` |
| `{{MIN_SDK}}` | Minimum SDK | `24` |
| `{{COMPILE_SDK}}` | Compile SDK | `35` |
| `{{TARGET_SDK}}` | Target SDK | `35` |
| `{{ABI}}` | ABI filter list entries (`"arm64-v8a"` or `"arm64-v8a", "x86_64"`) | `arm64-v8a` |
| `{{ORIENTATION}}` | Activity `screenOrientation` | `sensorLandscape` |

`MainActivity` keeps the fixed Java namespace `dev.laminar.android`; only `applicationId` varies.

## Expected prepared SDL2 Android root

The phase 3 fixture and phase 5 preparation command use this layout under `ANDROID_SDL2_ROOT`:

```text
include/SDL2/SDL.h          (the SDL2 headers)
lib/<abi>/libSDL2.so        (one shared library per prepared ABI)
java/org/libsdl/app/*.java  (SDLActivity and its helper Java classes)
version.txt                 (pinned SDL2 version recorded in the toolchain fingerprint)
```

## Staging shape

Generated C under the sources' common parent (`host/android/laminar_generated/`, or
`host/laminar_generated/` when sharing `host/common/`, with a per-ABI `<abi>/` subdirectory for
multi-ABI packages), shared host core (`host/common/`) and the Android host
(`host/android/main.c`) are compiled directly by NDK clang into
`app/src/main/jniLibs/<abi>/libmain.so` with `-fPIC -shared`, `-lSDL2 -llog -lm` and
`-Wl,-z,max-page-size=16384`. Gradle does not compile C. `libSDL2.so` and the SDL Java sources are
copied into the same project, and Gradle's `assembleDebug` produces
`app/build/outputs/apk/debug/app-debug.apk` or `bundleRelease` produces
`app/build/outputs/bundle/release/app-release.aab`.

## Manual slice check

With an Android SDK, NDK r27+, Gradle 8.11.1 (or the pinned wrapper), Java 17, `adb` and a prepared
SDL2 root:

1. Stage and replace the placeholders for `examples/platforms/game-2d/apps/empty.lm` or `pong.lm`
   as described above, using one or both ABIs (`arm64-v8a` on a device, `x86_64` on an emulator; pass
   the matching NDK target `aarch64-linux-android24` or `x86_64-linux-android24`).
2. Copy the SDL2 Java sources to `app/src/main/java/org/libsdl/app/` and each ABI's `libSDL2.so` to
   `app/src/main/jniLibs/<abi>/`.
3. Compile each ABI's `libmain.so` with NDK clang into `app/src/main/jniLibs/<abi>/` and verify
   `llvm-nm -D --defined-only libmain.so` lists `SDL_main`.
4. Run `gradle assembleDebug`, then `adb install -r app/build/outputs/apk/debug/app-debug.apk`.
5. Launch with
   `adb shell am start -n <applicationId>/dev.laminar.android.MainActivity`, and inspect logcat
   tag `LaminarGame` for the `surface ... logical ... content ...` line and the `finished after`
   line. `empty.lm` presents three frames then finishes; `pong.lm` should show an 800x600 logical
   canvas letterboxed with black bars at the display aspect ratio.
6. For a release AAB, set the signing environment variables/properties above and run
   `gradle bundleRelease`; validate the resulting `.aab` with `bundletool validate --bundle=...`.

## Status caveat

The profile, metadata, recipe and fake-tool staging paths are covered by toolchain-free Bun tests.
The real Android SDK/NDK/Gradle/SDL2 packaging and device/emulator pass require a machine with that
toolchain provisioned as above; without it those tests skip visibly with `UNAVAILABLE` naming the
missing pieces, and no emulator image is provisioned by repository CI.

## Optional touch/input device checks

These are opt-in manual checks on a device or emulator; the automated suite only asserts the
toolchain-free host wiring and skips APK/device cases when the Android tools are absent.

- `pong.lm` shows the host-drawn `Up`/`Down` bar on touch-capable devices (or after the first
  touch on a keyboard-only session); holding a button moves the left paddle, two fingers on one
  button keep it held until both release, and physical keys union with the bar. Tapping does not
  also fire a mouse event.
- `asteroids.lm` accepts three simultaneous fingers (steer, thrust, fire); sliding an owned
  contact outside its region keeps its action until release/cancel. `Back` clears held input,
  presents the app's quit (`Escape`) frame and finishes the activity.
- Rotate, background/resume and finish the activity and confirm no input sticks after resume.
