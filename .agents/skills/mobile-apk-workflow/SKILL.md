---
name: mobile-apk-workflow
description: >-
  Use this skill when building, testing, or troubleshooting the JFX mobile Android APK,
  handling Capacitor asset synchronization, Gradle build steps, or deep link configurations.
---

# Mobile APK Workflow & Build Cheatsheet

This skill outlines the process for building and verifying the JFX Mobile Android APK.

## Build Procedure

1. **Verify Environment**:
   - Ensure Java 21 is selected:
     ```bash
     export JAVA_HOME="$HOME/.local/share/mise/installs/java/21.0.2"
     export PATH="$JAVA_HOME/bin:$PATH"
     ```

2. **Full Build Script**:
   - Run the local build script at project root:
     ```bash
     ./build-apk-local.sh
     ```
   - This executes:
     1. `npx vite build` (bundles code and copies `public/` into `dist/`)
     2. `npx cap sync android` (syncs `dist/` to `android/app/src/main/assets/public/`)
     3. `cd android && ./gradlew assembleDebug` (assembles `app-debug.apk`)

3. **Output Location**:
   - `android/app/build/outputs/apk/debug/app-debug.apk`

## Common Troubleshooting

- **CORS / Preflight errors on mobile**: Check that `apiBaseUrl` uses `https://www.jfxjournal.site` (avoid 307) and that native calls use `CapacitorHttp`.
- **Single-use OAuth code failure**: Ensure only `App.tsx` listens to `CapApp.addListener('appUrlOpen')`.
- **Missing broker logos or icons**: Check that assets are present in `public/` before running `vite build`.
