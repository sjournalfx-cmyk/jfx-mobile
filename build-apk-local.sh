#!/usr/bin/env bash
set -e

echo "=== JFX Mobile APK Build ==="
echo "Node: $(node -v)"
echo "NPM: $(npm -v)"

# Auto-detect Java 21 if default java is an older version
if [ -d "$HOME/.local/share/mise/installs/java/21.0.2" ]; then
  export JAVA_HOME="$HOME/.local/share/mise/installs/java/21.0.2"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

echo "Java: $(java -version 2>&1 | head -n 1)"
echo ""

echo "=== 1/3 Building Vite ==="
npx vite build

echo ""
echo "=== 2/3 Syncing with Capacitor Android ==="
npx cap sync android

echo ""
echo "=== 3/3 Building APK with Gradle ==="
cd android
./gradlew assembleDebug

echo ""
echo "=== Build Complete! ==="
ls -lh app/build/outputs/apk/debug/app-debug.apk
