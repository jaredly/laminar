# Generic Android Gradle template

This directory is the pinned Gradle/AGP debug-packaging fixture introduced in phase 3 of
`docs/plans/game-2d-android-c.md`. Phase 5 turns it into the compiler's generated template; keep
it generic (no game-2d content) and bump `ANDROID_TEMPLATE_VERSION` in
`src/backends/c/boundary.ts` when its layout changes.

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
| `{{ABI}}` | Single ABI folder | `arm64-v8a` |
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

Generated C (`host/android/laminar_generated/`), shared host core (`host/common/`) and the Android
host (`host/android/main.c`) are compiled directly by NDK clang into
`app/src/main/jniLibs/<abi>/libmain.so` with `-fPIC -shared`, `-lSDL2 -llog -lm` and
`-Wl,-z,max-page-size=16384`. Gradle does not compile C. `libSDL2.so` and the SDL Java sources are
copied into the same project, and Gradle's `assembleDebug` produces
`app/build/outputs/apk/debug/app-debug.apk`.

## Manual slice check

With an Android SDK, NDK r27+, Gradle 8.11.1 (or the pinned wrapper), Java 17, `adb` and a prepared
SDL2 root:

1. Stage and replace the placeholders for `examples/platforms/game-2d/apps/empty.lm` or `pong.lm`
   as described above, using one ABI (`arm64-v8a` on a device, `x86_64` on an emulator; pass the
   matching NDK target `aarch64-linux-android24` or `x86_64-linux-android24`).
2. Copy the SDL2 Java sources to `app/src/main/java/org/libsdl/app/` and `libSDL2.so` to
   `app/src/main/jniLibs/<abi>/`.
3. Compile `libmain.so` with NDK clang into `app/src/main/jniLibs/<abi>/` and verify
   `llvm-nm -D --defined-only libmain.so` lists `SDL_main`.
4. Run `gradle assembleDebug`, then `adb install -r app/build/outputs/apk/debug/app-debug.apk`.
5. Launch with
   `adb shell am start -n <applicationId>/dev.laminar.android.MainActivity`, and inspect logcat
   tag `LaminarGame` for the `surface ... logical ... content ...` line and the `finished after`
   line. `empty.lm` presents three frames then finishes; `pong.lm` should show an 800x600 logical
   canvas letterboxed with black bars at the display aspect ratio.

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
